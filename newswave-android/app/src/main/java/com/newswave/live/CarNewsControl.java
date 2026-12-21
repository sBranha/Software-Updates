package com.newswave.live;

import android.content.ComponentName;
import android.content.Context;
import android.support.v4.media.MediaBrowserCompat;
import android.support.v4.media.MediaMetadataCompat;
import android.support.v4.media.session.MediaControllerCompat;
import android.support.v4.media.session.PlaybackStateCompat;
import android.util.Log;

/**
 * Android Auto shows one launcher icon per app. NewsWire's icon opens the radar
 * (templated weather app), which hides the separate spoken-news media entry. This
 * connects the radar screen to NewsWire's own media session so Play My News is
 * reachable from the car. Same app, same process: the caller check allows it.
 */
final class CarNewsControl {
    interface Listener { void changed(); }
    private final Context context;
    private final Listener listener;
    private MediaBrowserCompat browser;
    private MediaControllerCompat controller;
    private String pending;
    private boolean released;

    CarNewsControl(Context context,Listener listener){this.context=context;this.listener=listener;}

    private final MediaControllerCompat.Callback updates=new MediaControllerCompat.Callback(){
        @Override public void onPlaybackStateChanged(PlaybackStateCompat state){if(!released)listener.changed();}
        @Override public void onMetadataChanged(MediaMetadataCompat metadata){if(!released)listener.changed();}
    };

    void connect(){
        if(released||browser!=null)return;
        browser=new MediaBrowserCompat(context,new ComponentName(context,NewsWireMediaService.class),
            new MediaBrowserCompat.ConnectionCallback(){
                @Override public void onConnected(){
                    if(released)return;
                    try{
                        controller=new MediaControllerCompat(context,browser.getSessionToken());
                        controller.registerCallback(updates);
                        if(pending!=null){String id=pending;pending=null;playNow(id);}
                        if(prefetchWanted){prefetchWanted=false;prefetch();}
                    }catch(Exception error){Log.w("NewsWireAuto","News session unavailable",error);}
                    listener.changed();
                }
                @Override public void onConnectionFailed(){browser=null;listener.changed();}
                @Override public void onConnectionSuspended(){controller=null;browser=null;listener.changed();}
            },null);
        browser.connect();
    }

    /** Starts the chosen briefing; connects first if needed. */
    void play(String id){
        if(released||!CarBriefingText.playable(id))return;
        if(controller==null){pending=id;connect();return;}
        playNow(id);
    }
    private void playNow(String id){controller.getTransportControls().playFromMediaId(id,null);}

    private boolean prefetchWanted;
    /** Ask the news service to get both briefings ready in the background. */
    void prefetch(){
        if(released)return;
        if(controller==null){prefetchWanted=true;connect();return;}
        controller.getTransportControls().sendCustomAction(NewsWireMediaService.PREFETCH,null);
    }
    void pauseOrResume(){
        if(controller==null)return;
        if(playing())controller.getTransportControls().pause();
        else controller.getTransportControls().play();
    }
    void stop(){if(controller!=null)controller.getTransportControls().stop();}

    int state(){
        PlaybackStateCompat state=controller==null?null:controller.getPlaybackState();
        return state==null?PlaybackStateCompat.STATE_NONE:state.getState();
    }
    boolean playing(){
        int s=state();
        return s==PlaybackStateCompat.STATE_PLAYING||s==PlaybackStateCompat.STATE_BUFFERING;
    }
    boolean paused(){return state()==PlaybackStateCompat.STATE_PAUSED;}
    /** Status line the service publishes (e.g. "Loading fresh news…"). */
    String status(){
        if(controller==null)return browser==null?"Not connected":"Connecting…";
        MediaMetadataCompat metadata=controller.getMetadata();
        CharSequence line=metadata==null?null:
            metadata.getString(MediaMetadataCompat.METADATA_KEY_DISPLAY_SUBTITLE);
        PlaybackStateCompat state=controller.getPlaybackState();
        if(state!=null&&state.getState()==PlaybackStateCompat.STATE_ERROR&&state.getErrorMessage()!=null)
            line=state.getErrorMessage();
        return line==null?"Ready":line.toString();
    }
    String title(){
        MediaMetadataCompat metadata=controller==null?null:controller.getMetadata();
        String title=metadata==null?null:metadata.getString(MediaMetadataCompat.METADATA_KEY_TITLE);
        return title==null?"Spoken news":title;
    }

    void release(){
        released=true;
        if(controller!=null){controller.unregisterCallback(updates);controller=null;}
        if(browser!=null){try{browser.disconnect();}catch(Exception ignored){}browser=null;}
    }
}
