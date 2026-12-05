package com.nikonautoupload;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.SystemClock;

import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

/**
 * Speed test (0.9.5): measures the connection the app really uploads with — Wi-Fi with internet
 * first, otherwise 5G/LTE — using Cloudflare's public speed-test endpoints. Each direction is
 * capped at about 6 seconds and 25 MB, so a test on 5G costs at most ~50 MB of data.
 * Real Flickr uploads are timed too (recordUpload), so Home shows live speed without a test.
 */
final class SpeedTest {
    private static final String DOWN="https://speed.cloudflare.com/__down?bytes=";
    private static final String UP="https://speed.cloudflare.com/__up";
    private static final long MAX_BYTES=25L*1024*1024, MAX_MS=6000;

    static final class Result {
        String network="";double downMbps,upMbps;long pingMs;String error;
        String summary(){
            if(error!=null)return "Speed test failed on "+network+": "+error;
            return String.format(Locale.US,"%s  •  Upload %.1f Mbps  •  Download %.1f Mbps  •  Ping %d ms",network,upMbps,downMbps,pingMs);
        }
    }

    /** The network uploads use: Wi-Fi that reaches the internet, else cellular. */
    static Network pickNetwork(Context ctx,StringBuilder label){
        ConnectivityManager cm=(ConnectivityManager)ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        if(cm==null)return null;
        Network cell=null;
        for(Network n:cm.getAllNetworks()){
            NetworkCapabilities c=cm.getNetworkCapabilities(n);
            if(c==null||!c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)||!c.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))continue;
            if(c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)){label.append("Wi-Fi");return n;}
            if(c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)&&cell==null)cell=n;
        }
        if(cell!=null)label.append("5G/LTE");
        return cell;
    }

    static String labelFor(Context ctx,Network n){
        try{ConnectivityManager cm=(ConnectivityManager)ctx.getSystemService(Context.CONNECTIVITY_SERVICE);NetworkCapabilities c=cm.getNetworkCapabilities(n);
            if(c!=null&&c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI))return "Wi-Fi";if(c!=null&&c.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR))return "5G/LTE";}catch(Exception ignored){}
        return "network";
    }

    /** Blocking; run off the UI thread. Saves the result for Home and the PC. */
    static Result run(Context ctx){
        Result r=new Result();
        StringBuilder label=new StringBuilder();Network net=pickNetwork(ctx,label);
        r.network=label.length()==0?"no internet":label.toString();
        try{
            if(net==null)throw new IOException("no Wi-Fi or 5G with internet");
            // ping: time to first byte of a tiny download, best of 3
            long best=Long.MAX_VALUE;
            for(int i=0;i<3;i++){long t=SystemClock.elapsedRealtime();download(net,0,0);best=Math.min(best,SystemClock.elapsedRealtime()-t);}
            r.pingMs=best;
            r.downMbps=download(net,MAX_BYTES,MAX_MS);
            r.upMbps=upload(net,MAX_BYTES,MAX_MS);
        }catch(Exception e){r.error=e.getMessage()==null?e.getClass().getSimpleName():e.getMessage();}
        SharedPreferences p=ctx.getSharedPreferences("settings",Context.MODE_PRIVATE);
        p.edit().putString("speed_test_result",r.summary()).putLong("speed_test_time",System.currentTimeMillis()).apply();
        return r;
    }

    /** @return Mbps over the bytes read before the time cap. */
    private static double download(Network net,long bytes,long capMs) throws IOException {
        HttpURLConnection c=(HttpURLConnection)net.openConnection(new URL(DOWN+bytes));
        try{
            c.setConnectTimeout(8000);c.setReadTimeout(10000);c.setUseCaches(false);
            long start=SystemClock.elapsedRealtime(),got=0;
            try(InputStream in=c.getInputStream()){
                byte[] b=new byte[64*1024];int n;
                while((n=in.read(b))!=-1){got+=n;if(SystemClock.elapsedRealtime()-start>capMs)break;}
            }
            long ms=Math.max(1,SystemClock.elapsedRealtime()-start);
            return got*8.0/1000.0/ms;
        }finally{c.disconnect();}
    }

    /** Streams zeros until the size or time cap; @return Mbps. */
    private static double upload(Network net,long maxBytes,long capMs) throws IOException {
        HttpURLConnection c=(HttpURLConnection)net.openConnection(new URL(UP));
        try{
            c.setConnectTimeout(8000);c.setReadTimeout(15000);c.setDoOutput(true);c.setRequestMethod("POST");c.setUseCaches(false);
            c.setRequestProperty("Content-Type","application/octet-stream");c.setChunkedStreamingMode(64*1024);
            long start=SystemClock.elapsedRealtime(),sent=0;
            try(OutputStream out=c.getOutputStream()){
                byte[] b=new byte[64*1024];
                while(sent<maxBytes&&SystemClock.elapsedRealtime()-start<capMs){out.write(b);sent+=b.length;}
            }
            c.getResponseCode(); // wait until the server has it all
            long ms=Math.max(1,SystemClock.elapsedRealtime()-start);
            return sent*8.0/1000.0/ms;
        }finally{c.disconnect();}
    }

    /** Called after each real Flickr upload: bytes sent, time taken, network used. */
    static void recordUpload(Context ctx,long bytes,long ms,String network){
        if(bytes<256*1024||ms<=0)return; // too small to mean anything
        double mbps=bytes*8.0/1000.0/ms;
        ctx.getSharedPreferences("settings",Context.MODE_PRIVATE).edit()
            .putString("last_upload_speed",String.format(Locale.US,"%.1f Mbps over %s",mbps,network))
            .putLong("last_upload_speed_time",System.currentTimeMillis()).apply();
    }
}
