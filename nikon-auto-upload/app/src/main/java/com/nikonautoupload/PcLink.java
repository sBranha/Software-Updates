package com.nikonautoupload;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.util.Base64;

import org.json.JSONObject;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.*;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * PC Link (0.9.1): two-way settings sync with Camera Auto Upload for Windows over home Wi-Fi.
 *
 *  - Find the PC: UDP broadcast "NAU-DISCOVER" to port 2123; the PC answers "NAU-HERE|name|tcpPort".
 *  - Pair once: the PC shows a 6-digit code; the phone sends it and gets back a random 32-byte key,
 *    encrypted with a key made from the code. Wrong code = the reply can't be decrypted.
 *  - Sync: every frame after the first is AES-256-GCM with the shared key. Each synced setting
 *    carries the time it last changed; the newer side wins, key by key.
 *
 * Only runs on Wi-Fi. At a game (5G only) nothing here is used.
 */
final class PcLink {
    static final int TCP_PORT=2122, UDP_PORT=2123;
    private static final String META="nau_pclink";     // pairing + per-key change times
    private static final int TIMEOUT_MS=4000;
    private static final SecureRandom RNG=new SecureRandom();

    /** Settings both apps can edit. */
    static final String[] SYNC_KEYS={
        "flickr_key","flickr_secret","access_token","access_secret","flickr_name","flickr_nsid",
        "flickr_upload_enabled","public","daily_albums_enabled","album_max_photos","album_suffix","tags",
        "flickr_upload_long_side","upload_exact_order","auto_delete_after_upload","cleanup_keep_days",
        "next_session_name","overlay_team","overlay_event","overlay_player","overlay_number","overlay_position",
        "overlay_photographer","roster_text",OverlayProcessor.PREF_TEMPLATES
    };
    private static final Set<String> INT_KEYS=new HashSet<>(Arrays.asList("album_max_photos","flickr_upload_long_side","cleanup_keep_days"));
    private static final Set<String> BOOL_KEYS=new HashSet<>(Arrays.asList("flickr_upload_enabled","public","daily_albums_enabled","upload_exact_order","auto_delete_after_upload"));
    static boolean isSyncKey(String k){for(String s:SYNC_KEYS)if(s.equals(k))return true;return false;}

    /** Keys just written by a sync (listener callbacks arrive later on the main thread), so they aren't re-stamped as local edits. */
    private static final Map<String,Long> justApplied=new java.util.concurrent.ConcurrentHashMap<>();
    private static SharedPreferences.OnSharedPreferenceChangeListener watcher;

    static SharedPreferences meta(Context c){return c.getSharedPreferences(META,Context.MODE_PRIVATE);}
    static boolean isPaired(Context c){return !meta(c).getString("token","").isEmpty();}
    static String pcName(Context c){return meta(c).getString("pc_name","");}
    static String lastResult(Context c){return meta(c).getString("last_result","");}
    static long lastSync(Context c){return meta(c).getLong("last_sync",0);}

    /** Stamp local edits of synced settings with the time they changed. Call once per process. */
    static synchronized void watch(Context ctx){
        if(watcher!=null)return;
        Context app=ctx.getApplicationContext();
        SharedPreferences p=app.getSharedPreferences("settings",Context.MODE_PRIVATE);
        watcher=(prefs,key)->{
            if(key==null||!isSyncKey(key))return;
            Long t=justApplied.remove(key);if(t!=null&&System.currentTimeMillis()-t<30000)return;
            meta(app).edit().putLong("ts_"+key,System.currentTimeMillis()).apply();
        };
        p.registerOnSharedPreferenceChangeListener(watcher);
    }

    static void unpair(Context c){meta(c).edit().remove("token").remove("pc_name").remove("pc_ip").putString("last_result","Unlinked from PC").apply();}

    // ------------------------------------------------------------------ pairing

    /** @return a message for the user. Blocking: call off the UI thread. */
    static String pair(Context ctx,String code) throws Exception {
        code=code==null?"":code.replaceAll("[^0-9]","");
        if(code.length()!=6)throw new IOException("Enter the 6-digit code shown on the PC");
        Network wifi=wifi(ctx);if(wifi==null)throw new IOException("Connect the phone to the same Wi-Fi as the PC first");
        String[] pc=discover(wifi,null);if(pc==null)throw new IOException("Couldn't find the PC. Is Camera Auto Upload open on the PC, on the same Wi-Fi?");
        JSONObject hello=new JSONObject().put("op","pair").put("phoneId",phoneId(ctx)).put("name",Build.MANUFACTURER+" "+Build.MODEL).put("version",appVersion(ctx));
        JSONObject reply;
        try(Socket s=open(wifi,pc[0],Integer.parseInt(pc[2]))){
            DataOutputStream out=new DataOutputStream(new BufferedOutputStream(s.getOutputStream()));DataInputStream in=new DataInputStream(new BufferedInputStream(s.getInputStream()));
            writeFrame(out,hello.toString().getBytes(StandardCharsets.UTF_8));
            byte[] enc=readFrame(in);
            try{reply=new JSONObject(new String(decrypt(pairKey(code),enc),StandardCharsets.UTF_8));}
            catch(Exception wrong){throw new IOException("That code didn't match. Check the code on the PC and try again.");}
        }
        String token=reply.optString("token","");if(token.isEmpty())throw new IOException("The PC did not finish linking");
        meta(ctx).edit().putString("token",token).putString("pc_name",reply.optString("pcName",pc[1])).putString("pc_ip",pc[0]).putInt("pc_port",Integer.parseInt(pc[2])).apply();
        String r=sync(ctx);
        return "Linked to "+pcName(ctx)+". "+r;
    }

    // ------------------------------------------------------------------ sync

    /** One two-way exchange. Blocking. @return a short result for the user. */
    static synchronized String sync(Context ctx) throws Exception {
        SharedPreferences m=meta(ctx),p=ctx.getSharedPreferences("settings",Context.MODE_PRIVATE);
        String token=m.getString("token","");if(token.isEmpty())throw new IOException("Not linked to a PC");
        Network wifi=wifi(ctx);if(wifi==null)throw new IOException("Not on Wi-Fi");
        byte[] key=Base64.decode(token,Base64.NO_WRAP);
        String ip=m.getString("pc_ip","");int port=m.getInt("pc_port",TCP_PORT);
        JSONObject reply=null;IOException last=null;
        for(int attempt=0;attempt<2&&reply==null;attempt++){
            if(attempt==1||ip.isEmpty()){
                String[] pc=discover(wifi,m.getString("pc_id",""));
                if(pc==null)break;
                ip=pc[0];port=Integer.parseInt(pc[2]);m.edit().putString("pc_ip",ip).putInt("pc_port",port).apply();
            }
            try(Socket s=open(wifi,ip,port)){
                DataOutputStream out=new DataOutputStream(new BufferedOutputStream(s.getOutputStream()));DataInputStream in=new DataInputStream(new BufferedInputStream(s.getInputStream()));
                writeFrame(out,new JSONObject().put("op","sync").put("phoneId",phoneId(ctx)).toString().getBytes(StandardCharsets.UTF_8));
                JSONObject req=new JSONObject().put("values",localValues(p,m)).put("status",status(ctx,p));
                writeFrame(out,encrypt(key,req.toString().getBytes(StandardCharsets.UTF_8)));
                byte[] frame=readFrame(in);
                if(frame.length==0){unpair(ctx);throw new IllegalStateException("The PC removed this phone. Link again from Settings ▸ PC Link.");}
                reply=new JSONObject(new String(decrypt(key,frame),StandardCharsets.UTF_8));
            }catch(IOException e){last=e;}
        }
        if(reply==null){String r="PC not reachable"+(last==null?"":" ("+last.getMessage()+")");m.edit().putString("last_result",r).apply();throw new IOException(r);}
        int changed=applyRemote(p,m,reply.optJSONObject("values"));
        if(!reply.optString("pcName","").isEmpty())m.edit().putString("pc_name",reply.optString("pcName")).apply();
        if(!reply.optString("pcId","").isEmpty())m.edit().putString("pc_id",reply.optString("pcId")).apply();
        String r=changed==0?"Up to date":"Updated "+changed+" setting"+(changed==1?"":"s")+" from the PC";
        m.edit().putLong("last_sync",System.currentTimeMillis()).putString("last_result",r).apply();
        return r;
    }

    private static JSONObject localValues(SharedPreferences p,SharedPreferences m) throws Exception {
        JSONObject o=new JSONObject();
        for(String k:SYNC_KEYS){
            if(!p.contains(k))continue;
            JSONObject v=new JSONObject();
            if(INT_KEYS.contains(k)){v.put("t","i").put("v",p.getInt(k,0));}
            else if(BOOL_KEYS.contains(k)){v.put("t","b").put("v",p.getBoolean(k,false));}
            else{v.put("t","s").put("v",p.getString(k,""));}
            v.put("ts",m.getLong("ts_"+k,0));
            o.put(k,v);
        }
        return o;
    }

    private static int applyRemote(SharedPreferences p,SharedPreferences m,JSONObject values){
        if(values==null)return 0;
        int changed=0;SharedPreferences.Editor e=p.edit(),me=m.edit();
        for(String k:SYNC_KEYS){
            JSONObject v=values.optJSONObject(k);if(v==null)continue;
            long ts=v.optLong("ts",0);if(ts<=m.getLong("ts_"+k,0))continue;
            String t=v.optString("t","s");
            if("i".equals(t))e.putInt(k,v.optInt("v",0));
            else if("b".equals(t))e.putBoolean(k,v.optBoolean("v",false));
            else e.putString(k,v.optString("v",""));
            me.putLong("ts_"+k,ts);justApplied.put(k,System.currentTimeMillis());changed++;
        }
        if(changed>0){
            // A changed album name or Flickr login must not reuse the old album cache.
            e.remove("flickr_album_cache_base").remove("flickr_album_cache_id").remove("flickr_album_cache_title").remove("flickr_album_cache_count");
            me.commit();e.commit();
        }
        return changed;
    }

    private static JSONObject status(Context ctx,SharedPreferences p) throws Exception {
        boolean session=p.getBoolean("session_active",false);
        return new JSONObject()
            .put("app",appVersion(ctx)).put("device",Build.MANUFACTURER+" "+Build.MODEL)
            .put("camera",p.getBoolean("usb_tether_active",false)?p.getString("usb_camera_name","USB-C camera"):p.getString("ftp_state",""))
            .put("sessionActive",session).put("sessionName",p.getString("session_name",""))
            .put("received",session?p.getInt("session_received",0):p.getInt("total_received",0))
            .put("uploaded",session?p.getInt("session_uploaded",0):p.getInt("total_uploaded",0))
            .put("pending",p.getStringSet("pending_uploads",Collections.emptySet()).size())
            .put("failed",p.getStringSet("failed_upload_uris",Collections.emptySet()).size())
            .put("album",p.getString("last_album_name","")).put("albumCount",p.getInt("last_album_count",0))
            .put("flickrConnected",!p.getString("access_token","").isEmpty())
            .put("uploadSpeed",p.getString("last_upload_speed","")).put("speedTest",p.getString("speed_test_result",""))
            .put("events",p.getString("event_log",""));
    }

    // ------------------------------------------------------------------ network plumbing

    /** The phone's Wi-Fi network, or null. Sockets are bound to it so a 5G upload path can't steal them. */
    static Network wifi(Context ctx){
        ConnectivityManager cm=(ConnectivityManager)ctx.getSystemService(Context.CONNECTIVITY_SERVICE);if(cm==null)return null;
        for(Network n:cm.getAllNetworks()){NetworkCapabilities c=cm.getNetworkCapabilities(n);if(c!=null&&c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))return n;}
        return null;
    }

    private static Socket open(Network wifi,String ip,int port) throws IOException {
        Socket s=new Socket();wifi.bindSocket(s);s.connect(new InetSocketAddress(ip,port),TIMEOUT_MS);s.setSoTimeout(15000);return s;
    }

    /** @return {ip, pcName, tcpPort, pcId} of the PC, or null. */
    private static String[] discover(Network wifi,String preferId){
        try(DatagramSocket ds=new DatagramSocket()){
            wifi.bindSocket(ds);ds.setBroadcast(true);ds.setSoTimeout(700);
            byte[] q="NAU-DISCOVER".getBytes(StandardCharsets.UTF_8);
            String[] first=null;
            for(int round=0;round<4;round++){
                ds.send(new DatagramPacket(q,q.length,InetAddress.getByName("255.255.255.255"),UDP_PORT));
                long until=System.currentTimeMillis()+700;
                while(System.currentTimeMillis()<until){
                    try{
                        byte[] buf=new byte[512];DatagramPacket r=new DatagramPacket(buf,buf.length);ds.receive(r);
                        String[] parts=new String(r.getData(),0,r.getLength(),StandardCharsets.UTF_8).split("\\|");
                        if(parts.length<3||!"NAU-HERE".equals(parts[0]))continue;
                        String[] pc={r.getAddress().getHostAddress(),parts[1],parts[2],parts.length>3?parts[3]:""};
                        if(preferId==null||preferId.isEmpty()||preferId.equals(pc[3]))return pc;
                        if(first==null)first=pc;
                    }catch(SocketTimeoutException t){break;}
                }
            }
            return first;
        }catch(Exception e){return null;}
    }

    private static void writeFrame(DataOutputStream out,byte[] b) throws IOException {out.writeInt(b.length);out.write(b);out.flush();}
    private static byte[] readFrame(DataInputStream in) throws IOException {int n=in.readInt();if(n<0||n>16*1024*1024)throw new IOException("Bad reply from PC");byte[] b=new byte[n];in.readFully(b);return b;}

    // ------------------------------------------------------------------ crypto (AES-256-GCM: 12-byte nonce + ciphertext + 16-byte tag)

    static byte[] encrypt(byte[] key,byte[] plain) throws Exception {
        byte[] nonce=new byte[12];RNG.nextBytes(nonce);
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,new SecretKeySpec(key,"AES"),new GCMParameterSpec(128,nonce));
        byte[] ct=c.doFinal(plain);byte[] out=new byte[12+ct.length];System.arraycopy(nonce,0,out,0,12);System.arraycopy(ct,0,out,12,ct.length);return out;
    }
    static byte[] decrypt(byte[] key,byte[] data) throws Exception {
        if(data.length<28)throw new IOException("Short frame");
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.DECRYPT_MODE,new SecretKeySpec(key,"AES"),new GCMParameterSpec(128,data,0,12));
        return c.doFinal(data,12,data.length-12);
    }
    private static byte[] pairKey(String code) throws Exception {return MessageDigest.getInstance("SHA-256").digest(("NAU-pair:"+code).getBytes(StandardCharsets.UTF_8));}

    private static String phoneId(Context ctx){
        SharedPreferences m=meta(ctx);String id=m.getString("phone_id","");
        if(id.isEmpty()){byte[] b=new byte[12];RNG.nextBytes(b);id=Base64.encodeToString(b,Base64.NO_WRAP|Base64.URL_SAFE);m.edit().putString("phone_id",id).apply();}
        return id;
    }
    static String appVersion(Context ctx){try{return ctx.getPackageManager().getPackageInfo(ctx.getPackageName(),0).versionName;}catch(Exception e){return "";}}
}
