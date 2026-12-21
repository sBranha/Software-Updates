package com.newswave.live;

import android.annotation.SuppressLint;
import android.app.Presentation;
import android.content.Context;
import android.graphics.Color;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Surface;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * GPU vector map for the Android Auto radar screen (MapLibre GL, the same engine
 * as the phone driving map). The car host's Surface backs a private virtual
 * display; a Presentation on it holds a WebView that draws the map. Zoom, pan
 * and heading changes are animated on the GPU instead of re-stitching bitmaps.
 * Any failure reports back so the classic bitmap renderer can take over.
 */
final class GlCarMap {
    interface Listener { void ready(); void failed(String reason); }
    private static final String LOG="NewsWireAuto";
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Context context;
    private final Listener listener;
    private VirtualDisplay display;
    private Presentation presentation;
    private WebView web;
    private volatile boolean loaded,released;
    // Watchdog: the page reports in every few seconds. If it goes quiet (WebView
    // paused, GPU stalled, phone display off) or never draws, hand over to the
    // classic map instead of leaving the car screen black.
    private volatile long lastAlive;private volatile int frames;
    private final Runnable watchdog=new Runnable(){
        @Override public void run(){
            if(released)return;
            long quiet=android.os.SystemClock.uptimeMillis()-lastAlive;
            if(loaded&&quiet>15000){fail("map stopped responding for "+quiet/1000+" s");return;}
            if(loaded&&frames==0&&quiet<15000&&android.os.SystemClock.uptimeMillis()-readyAt>12000){
                fail("map never drew a frame");return;}
            main.postDelayed(this,5000);
        }
    };
    private long readyAt;
    private String pendingState;

    GlCarMap(Context context,Listener listener){this.context=context;this.listener=listener;}

    /** Must be called on the main thread. Returns false if the map can't start here. */
    @SuppressLint("SetJavaScriptEnabled")
    boolean start(Surface surface,int width,int height,int dpi){
        try{
            DisplayManager displays=(DisplayManager)context.getSystemService(Context.DISPLAY_SERVICE);
            display=displays.createVirtualDisplay("NewsWireCarMap",width,height,Math.max(120,dpi),surface,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY);
            if(display==null)return false;
            presentation=new Presentation(context,display.getDisplay());
            web=new WebView(presentation.getContext());
            web.setBackgroundColor(Color.rgb(13,26,39));
            WebSettings settings=web.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setAllowFileAccess(true);
            settings.setCacheMode(WebSettings.LOAD_DEFAULT);
            settings.setMediaPlaybackRequiresUserGesture(true);
            web.addJavascriptInterface(new Bridge(),"NWBridge");
            web.setWebViewClient(new WebViewClient(){
                @Override public void onPageFinished(WebView view,String url){
                    if(pendingState!=null)run("nw.state("+pendingState+")");
                }
            });
            presentation.setContentView(web,new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,ViewGroup.LayoutParams.MATCH_PARENT));
            presentation.show();
            web.loadUrl("file:///android_asset/car_map.html");
            // A map that never loads (no WebGL on this phone, blocked style) falls back.
            main.postDelayed(()->{if(!loaded&&!released)fail("map did not load within 20 s");},20000);
            return true;
        }catch(Throwable error){
            Log.w(LOG,"Vector car map unavailable",error);
            release();
            return false;
        }
    }

    /** Full map state as JSON (see car_map.html nw.state). Safe from any thread. */
    void state(String json){
        main.post(()->{pendingState=json;if(loaded)run("nw.state("+json+")");});
    }
    void zoomBy(double delta){call("nw.zoomBy("+delta+")");}
    void scaleBy(float factor,float x,float y){call("nw.scaleBy("+factor+","+x+","+y+")");}
    void panBy(float dx,float dy){call("nw.panBy("+dx+","+dy+")");}
    void fling(float vx,float vy){call("nw.fling("+vx+","+vy+")");}
    void warnings(String geojson){call("nw.warnings("+geojson+")");}

    private void call(String script){main.post(()->{if(loaded)run(script);});}
    private void run(String script){
        if(web==null||released)return;
        try{web.evaluateJavascript(script,null);}catch(Throwable ignored){}
    }
    private void fail(String reason){
        if(released)return;
        Log.w(LOG,"Vector car map failed: "+reason);
        release();
        listener.failed(reason);
    }

    /** Must be called on the main thread. */
    void release(){
        released=true;
        main.removeCallbacksAndMessages(null);
        try{if(presentation!=null)presentation.dismiss();}catch(Throwable ignored){}
        try{if(web!=null){web.stopLoading();web.destroy();}}catch(Throwable ignored){}
        try{if(display!=null)display.release();}catch(Throwable ignored){}
        presentation=null;web=null;display=null;
    }

    private final class Bridge {
        @JavascriptInterface public void ready(){
            main.post(()->{
                if(released)return;
                loaded=true;
                readyAt=lastAlive=android.os.SystemClock.uptimeMillis();
                main.postDelayed(watchdog,5000);
                if(pendingState!=null)run("nw.state("+pendingState+")");
                listener.ready();
            });
        }
        @JavascriptInterface public void failed(String reason){main.post(()->fail(String.valueOf(reason)));}
        @JavascriptInterface public void alive(int drawn){
            lastAlive=android.os.SystemClock.uptimeMillis();frames=drawn;
        }
    }
}
