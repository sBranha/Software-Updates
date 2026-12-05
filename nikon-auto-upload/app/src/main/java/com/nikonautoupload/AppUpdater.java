package com.nikonautoupload;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.*;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;

import org.json.JSONObject;

import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Locale;

/**
 * In-app updates (0.9.1). GitHub publishes each permanently signed build to the
 * camera-auto-upload-updates branch with a small latest.json. The app checks it, downloads the
 * APK, checks its SHA-256 and hands it to Android's installer; the user taps Install once.
 * Never offered while a game session is running or the camera is connected.
 */
final class AppUpdater {
    // 0.9.8: GitHub's API serves the file as it is now; raw.githubusercontent.com caches for ~5 minutes.
    static final String API="https://api.github.com/repos/sBranha/Software-Updates/contents/android/";
    static final String MANIFEST=API+"latest.json?ref=camera-auto-upload-updates";
    static final String APK=API+"CameraAutoUpload.apk?ref=camera-auto-upload-updates";
    static final String ACTION_INSTALL_STATUS="com.nikonautoupload.INSTALL_STATUS";
    private static final long CHECK_EVERY_MS=6*60*60*1000L;

    static SharedPreferences store(Context c){return c.getSharedPreferences("nau_updates",Context.MODE_PRIVATE);}

    static long installedCode(Context c){
        try{android.content.pm.PackageInfo pi=c.getPackageManager().getPackageInfo(c.getPackageName(),0);return Build.VERSION.SDK_INT>=28?pi.getLongVersionCode():pi.versionCode;}catch(Exception e){return 0;}
    }

    /** Newer version waiting to be installed, e.g. "0.9.2", or "" when up to date. */
    static String availableVersion(Context c){
        SharedPreferences s=store(c);
        return s.getLong("code",0)>installedCode(c)?s.getString("name",""):"";
    }

    /** Busy = installing now would interrupt a game. */
    static String busyReason(Context c){
        SharedPreferences p=c.getSharedPreferences("settings",Context.MODE_PRIVATE);
        if(p.getBoolean("session_active",false))return "A game session is running. End it first, then update.";
        if(p.getBoolean("usb_tether_active",false))return "The camera is connected. Unplug it first, then update.";
        return "";
    }

    /** Blocking network check. @param force ignore the 6-hour spacing. @return the newer version name, or "". */
    static String check(Context c,boolean force) throws Exception {
        SharedPreferences s=store(c);
        long now=System.currentTimeMillis();
        if(!force&&now-s.getLong("checked",0)<CHECK_EVERY_MS)return availableVersion(c);
        HttpURLConnection h=(HttpURLConnection)new URL(MANIFEST).openConnection();
        try{
            h.setConnectTimeout(15000);h.setReadTimeout(20000);h.setUseCaches(false);h.setRequestProperty("Accept","application/vnd.github.raw");
            if(h.getResponseCode()!=200)throw new IOException("Update server answered "+h.getResponseCode());
            JSONObject j=new JSONObject(readAll(h.getInputStream()));
            s.edit().putLong("checked",now).putString("name",j.optString("versionName","")).putLong("code",j.optLong("versionCode",0))
                .putString("apk",j.optString("apk","")).putString("sha256",j.optString("sha256","").toLowerCase(Locale.US)).apply();
        }finally{h.disconnect();}
        return availableVersion(c);
    }

    /** Download, verify and open Android's install prompt. Call off the UI thread; UI calls are posted to the activity. */
    static void downloadAndInstall(Activity a) throws Exception {
        SharedPreferences s=store(a);
        String url=APK,sha=s.getString("sha256","");
        if(s.getString("apk","").isEmpty())throw new IOException("No update to install");
        File dir=new File(a.getCacheDir(),"updates");dir.mkdirs();
        File apk=new File(dir,"update.apk");
        MessageDigest md=MessageDigest.getInstance("SHA-256");
        HttpURLConnection h=(HttpURLConnection)new URL(url).openConnection();
        try{
            h.setConnectTimeout(15000);h.setReadTimeout(60000);h.setUseCaches(false);h.setRequestProperty("Accept","application/vnd.github.raw");
            if(h.getResponseCode()!=200)throw new IOException("Download failed ("+h.getResponseCode()+")");
            try(InputStream in=h.getInputStream();OutputStream out=new FileOutputStream(apk)){byte[] b=new byte[64*1024];int n;while((n=in.read(b))!=-1){out.write(b,0,n);md.update(b,0,n);}}
        }finally{h.disconnect();}
        StringBuilder hex=new StringBuilder();for(byte x:md.digest())hex.append(String.format(Locale.US,"%02x",x));
        if(!sha.isEmpty()&&!sha.equals(hex.toString())){apk.delete();throw new IOException("The download didn't match its checksum. Try again.");}

        PackageInstaller pi=a.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params=new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(a.getPackageName());
        // 0.9.6: always show Android's own Install prompt. Asking for a silent update made some phones cancel it.
        int id=pi.createSession(params);
        try(PackageInstaller.Session session=pi.openSession(id)){
            try(InputStream in=new FileInputStream(apk);OutputStream out=session.openWrite("base.apk",0,apk.length())){byte[] b=new byte[64*1024];int n;while((n=in.read(b))!=-1)out.write(b,0,n);session.fsync(out);}
            Intent status=new Intent(a,MainActivity.class).setAction(ACTION_INSTALL_STATUS).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags=PendingIntent.FLAG_UPDATE_CURRENT|(Build.VERSION.SDK_INT>=31?PendingIntent.FLAG_MUTABLE:0);
            PendingIntent pending=PendingIntent.getActivity(a,4711,status,flags);
            session.commit(pending.getIntentSender());
        }
    }

    /** MainActivity forwards the installer's status intent here. @return a message for the user, or null. */
    static String onInstallStatus(Activity a,Intent i){
        int st=i.getIntExtra(PackageInstaller.EXTRA_STATUS,PackageInstaller.STATUS_FAILURE);
        if(st==PackageInstaller.STATUS_PENDING_USER_ACTION){
            Intent confirm=Build.VERSION.SDK_INT>=33?i.getParcelableExtra(Intent.EXTRA_INTENT,Intent.class):i.getParcelableExtra(Intent.EXTRA_INTENT);
            if(confirm!=null){try{a.startActivity(confirm);}catch(Exception e){return "Couldn't open the installer: "+e.getMessage();}}
            return null;
        }
        if(st==PackageInstaller.STATUS_SUCCESS)return "Updated.";
        if(st==PackageInstaller.STATUS_FAILURE_ABORTED)return "Update cancelled.";
        String msg=i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        if(st==PackageInstaller.STATUS_FAILURE_CONFLICT||st==PackageInstaller.STATUS_FAILURE_INCOMPATIBLE)
            return "This update is signed differently from the installed app. Uninstall the app once, then install the new version; after that, updates install on top.";
        return "Update failed"+(msg==null?"":": "+msg);
    }

    /** Android asks once whether this app may install updates. */
    static boolean canInstall(Context c){return Build.VERSION.SDK_INT<26||c.getPackageManager().canRequestPackageInstalls();}
    static Intent allowInstallsIntent(Context c){return new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,Uri.parse("package:"+c.getPackageName()));}

    private static String readAll(InputStream in) throws IOException {try(InputStream s=in){ByteArrayOutputStream b=new ByteArrayOutputStream();byte[] x=new byte[8192];int n;while((n=s.read(x))!=-1)b.write(x,0,n);return b.toString("UTF-8");}}

    /** After an update, start the background service again so the phone is ready without opening the app. */
    public static final class PackageReplacedReceiver extends BroadcastReceiver {
        @Override public void onReceive(Context c,Intent i){
            if(!Intent.ACTION_MY_PACKAGE_REPLACED.equals(i.getAction()))return;
            try{Intent s=new Intent(c,DirectTransferService.class).putExtra("mode","z8ap");if(Build.VERSION.SDK_INT>=26)c.startForegroundService(s);else c.startService(s);}catch(Exception ignored){}
        }
    }
}
