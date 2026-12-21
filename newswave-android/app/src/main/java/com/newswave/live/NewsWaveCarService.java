package com.newswave.live;

import android.Manifest;
import android.content.Intent;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.Typeface;
import androidx.core.graphics.drawable.IconCompat;
import androidx.car.app.model.CarIcon;
import androidx.car.app.model.ActionStrip;
import androidx.car.app.navigation.model.MapController;
import android.location.Location;
import android.location.LocationManager;
import android.location.LocationListener;
import android.os.Looper;
import androidx.lifecycle.Lifecycle;
import android.os.Build;
import android.util.Log;
import android.view.Surface;
import androidx.annotation.NonNull;
import androidx.car.app.AppManager;
import androidx.car.app.CarAppService;
import androidx.car.app.CarContext;
import androidx.car.app.Screen;
import androidx.car.app.Session;
import androidx.car.app.SurfaceCallback;
import androidx.car.app.SurfaceContainer;
import androidx.car.app.model.Action;
import androidx.car.app.model.Header;
import androidx.car.app.model.ItemList;
import androidx.car.app.model.ListTemplate;
import androidx.car.app.model.Pane;
import androidx.car.app.model.PaneTemplate;
import androidx.car.app.model.Row;
import androidx.car.app.model.Template;
import androidx.car.app.navigation.model.MapWithContentTemplate;
import androidx.car.app.validation.HostValidator;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.Callable;

/**
 * Android Auto WEATHER app service. No video, animated radar loops, or browser UI on the car.
 * NOAA data remains freely accessible. A distinct Android Auto host supplies the safe controls.
 */
public final class NewsWaveCarService extends CarAppService {
    private static final String LOG="NewsWaveAuto";

    @NonNull @Override public HostValidator createHostValidator() {
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) return HostValidator.ALLOW_ALL_HOSTS_VALIDATOR;
        return new HostValidator.Builder(this)
                .addAllowedHosts(androidx.car.app.R.array.hosts_allowlist_sample).build();
    }
    @NonNull @Override public Session onCreateSession() { return new RadarSession(); }

    private final class RadarSession extends Session {
        @NonNull @Override public Screen onCreateScreen(@NonNull Intent intent) {
            return new RadarScreen(getCarContext());
        }
    }
    private static final class Station {
        final String id, name;
        final double lat, lon;
        Station(String i,String n,double a,double o){id=i;name=n;lat=a;lon=o;}
    }

    private static List<Station> readStations(Context context) {
        ArrayList<Station> found = new ArrayList<>();
        try (InputStream is=context.getAssets().open("stations.js")) {
            ByteArrayOutputStream out=new ByteArrayOutputStream();
            byte[] b=new byte[8192]; int n;
            while((n=is.read(b))!=-1)out.write(b,0,n);
            String js=new String(out.toByteArray(),StandardCharsets.UTF_8);
            int first=js.indexOf('['),last=js.lastIndexOf(']');
            JSONArray arr=new JSONArray(js.substring(first,last+1));
            for(int i=0;i<arr.length();i++){
                JSONObject o=arr.getJSONObject(i);
                String id=o.getString("id").toUpperCase(Locale.US);
                if(!id.matches("[A-Z0-9]{4}"))continue;
                found.add(new Station(id,o.optString("name",id),o.getDouble("lat"),o.getDouble("lon")));
            }
        }catch(Exception e){Log.w(LOG,"NOAA station catalog missing",e);}
        if(found.isEmpty())found.add(new Station("KHTX","Huntsville / Hytop, Alabama",34.93056,-86.08361));
        return found;
    }

    private static double sqDist(Station s,double lat,double lon){
        double dlat=(s.lat-lat), dlon=(s.lon-lon)*Math.cos(Math.toRadians(lat));
        return dlat*dlat+dlon*dlon;
    }
    private static Location recentLocation(Context context){
        if(Build.VERSION.SDK_INT>=23
                &&context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)!=PackageManager.PERMISSION_GRANTED
                &&context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED)return null;
        try {
            LocationManager manager=(LocationManager)context.getSystemService(Context.LOCATION_SERVICE);
            Location best=null;
            for(String provider:manager.getProviders(true)){
                Location candidate=manager.getLastKnownLocation(provider);
                if(candidate!=null && (best==null || candidate.getTime()>best.getTime()))best=candidate;
            }
            if(best!=null && System.currentTimeMillis()-best.getTime()<30*60*1000L)return best;
        }catch(Exception e){Log.w(LOG,"Location not available",e);}
        return null;
    }

    private static final class RadarScreen extends Screen {
        private final List<Station> stations;
        private Station chosen;
        private String mode="SR_BREF";
        private boolean nationwide=true; // Use NOAA national mosaic by default; local products are opt-in.
        private boolean follow=true;
        private volatile Location lastFix;
        private LocationManager locationManager;
        private LocationListener locationListener;
        private final RadarRenderer renderer;
        private boolean warningsEnabled=true;
        private String lastWarningHere;
        private String mapStyle="satellite";
        private boolean perspective3d=true;
        // Spoken news lives behind this radar screen: Android Auto shows one icon per app.
        Screen newsView;
        final CarNewsControl news;
        private final android.os.Handler radarRefreshHandler=
            new android.os.Handler(Looper.getMainLooper());
        private final Runnable radarRefreshTask=new Runnable(){
            @Override public void run(){
                renderer.refresh();
                radarRefreshHandler.postDelayed(this,5L*60*1000);
            }
        };
        RadarScreen(CarContext context){
            super(context);
            news=new CarNewsControl(context,()->{Screen shown=newsView;if(shown!=null)shown.invalidate();});
            news.prefetch(); // briefings ready before the driver taps Play
            renderer=new RadarRenderer(context,context.getCacheDir());
            stations=readStations(context);
            String old=context.getSharedPreferences("newswave-car",Context.MODE_PRIVATE).getString("station","KHTX");
            chosen=find(old);
            mapStyle=context.getSharedPreferences("newswave-car",Context.MODE_PRIVATE)
                .getString("map_style","satellite");
            if("terrain".equals(mapStyle))mapStyle="road";
            perspective3d=context.getSharedPreferences("newswave-car",Context.MODE_PRIVATE)
                .getBoolean("perspective_3d",true);
            renderer.setMapStyle(mapStyle);
            renderer.setPerspective(perspective3d);
            try{context.getCarService(AppManager.class).setSurfaceCallback(renderer);}catch(Exception e){Log.w(LOG,"No map surface yet",e);}
            renderer.change(chosen,mode,nationwide);
            renderer.onWarnings=()->{ // redraw the panel only when "inside a warning" changes
                String here=renderer.warningHere();
                if(!java.util.Objects.equals(here,lastWarningHere)){lastWarningHere=here;invalidate();}
            };
            renderer.setWarningVisibility(true);
            startFollowing();
            getLifecycle().addObserver((androidx.lifecycle.LifecycleEventObserver)(source,event)->{
              if(event==Lifecycle.Event.ON_START){
                // NWS MRMS updates about every five minutes. Refresh even
                // when the vehicle is parked and the GPS has not moved.
                radarRefreshHandler.removeCallbacks(radarRefreshTask);
                radarRefreshHandler.postDelayed(radarRefreshTask,5L*60*1000);
              }
              if(event==Lifecycle.Event.ON_STOP || event==Lifecycle.Event.ON_DESTROY){
                radarRefreshHandler.removeCallbacks(radarRefreshTask);
              }
              if(event==Lifecycle.Event.ON_DESTROY){
                news.release(); // car disconnected: the service pauses rather than moving audio to the phone
                if(locationManager!=null&&locationListener!=null)
                  try{locationManager.removeUpdates(locationListener);}catch(Exception ignored){}
                renderer.close();
              }
            });
        }
        private void startFollowing(){
          if(locationListener!=null && locationManager!=null){
            try{locationManager.removeUpdates(locationListener);}catch(Exception ignored){}
            locationListener=null;
          }
          Location start=recentLocation(getCarContext());
          if(start!=null)onPosition(start);
          Context context=getCarContext();
          if(context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED
            &&context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)!=PackageManager.PERMISSION_GRANTED)return;
          try{
            locationManager=(LocationManager)context.getSystemService(Context.LOCATION_SERVICE);
            locationListener=this::onPosition;
            for(String provider:locationManager.getProviders(true)){
              locationManager.requestLocationUpdates(provider,1500,3,locationListener,Looper.getMainLooper());
            }
          }catch(Exception ex){Log.w(LOG,"Car GPS unavailable",ex);}
        }
        private void onPosition(Location loc){
          if(loc==null||!loc.hasAccuracy()||loc.getAccuracy()>120f||
             System.currentTimeMillis()-loc.getTime()>45000L)return;
          Location previous=lastFix;
          if(previous!=null){
            // Reject older network fixes, or coarse fixes that would yank the
            // vehicle marker away from a fresh accurate GPS measurement.
            if(loc.getElapsedRealtimeNanos()<=previous.getElapsedRealtimeNanos())return;
            if(loc.getAccuracy()>previous.getAccuracy()*3f &&
               loc.getTime()-previous.getTime()<10000L)return;
          }
          lastFix=new Location(loc);
          if(!follow)return;
          float course=0f;boolean hasCourse=false;
          float traveled=previous==null?0f:previous.distanceTo(loc);
          float elapsed=previous==null?0f:(loc.getTime()-previous.getTime())/1000f;
          float displacementSpeed=elapsed>0f && elapsed<30f ? traveled/elapsed:0f;
          boolean moving=(loc.hasSpeed() && loc.getSpeed()>=1.5f)
              ||(traveled>=12f && displacementSpeed>=1.8f && loc.getAccuracy()<35f);
          if(moving && loc.hasBearing() && loc.hasSpeed() && loc.getSpeed()>=1.5f){
              course=loc.getBearing();hasCourse=true;
          }else if(moving && previous!=null && traveled>=8f){
              course=previous.bearingTo(loc);hasCourse=true;
          }
          renderer.setPosition(loc.getLatitude(),loc.getLongitude(),hasCourse?course:Float.NaN,
              loc.hasAccuracy()?loc.getAccuracy():20f,!moving);
          Station nearest=chosen;double best=Double.MAX_VALUE;
          for(Station station:stations){
            double d=sqDist(station,loc.getLatitude(),loc.getLongitude());
            if(d<best){best=d;nearest=station;}
          }
          if(nearest!=chosen){chosen=nearest;renderer.change(chosen,mode,nationwide);invalidate();}
        }
        private Station find(String id){
            for(Station s:stations)if(s.id.equals(id))return s;
            return stations.get(0);
        }
        void choose(Station s){
            // Station selection is explicit map navigation. A previously panned
            // center (e.g. Florida) must not override the selected radar site.
            follow=false;
            chosen=s;
            nationwide=false;
            renderer.focusStation(s);
            getCarContext().getSharedPreferences("newswave-car",Context.MODE_PRIVATE)
                .edit().putString("station",s.id).apply();
            renderer.change(chosen,mode,nationwide);
            invalidate();
        }
        private void changeMode(){
            if("SR_BREF".equals(mode))mode="SR_BVEL";
            else if("SR_BVEL".equals(mode))mode="BDHC";
            else if("BDHC".equals(mode))mode="BOHA";
            else mode="SR_BREF";
            // National mosaic supports reflectivity only. Other products
            // require the selected local NOAA station.
            if(!"SR_BREF".equals(mode))nationwide=false;
            renderer.change(chosen,mode,nationwide);invalidate();
        }
        private String productName(){
            switch(mode){
                case "SR_BVEL":return "Radial wind velocity";
                case "BDHC":return "Precipitation type";
                case "BOHA":return "1-hour rainfall";
                default:return "Reflectivity";
            }
        }

        // Android Auto owns the panel position. Keep the panel minimal, and use
        // its standard PAN control for a map-focused view on supported hosts.
        private CarIcon mapIcon(String symbol){
            Bitmap bmp=Bitmap.createBitmap(48,48,Bitmap.Config.ARGB_8888);
            Canvas c=new Canvas(bmp);
            Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
            paint.setColor(Color.WHITE);
            paint.setTypeface(Typeface.DEFAULT_BOLD);
            paint.setTextAlign(Paint.Align.CENTER);
            paint.setTextSize(symbol.length()>1?24:36);
            c.drawText(symbol,24,35,paint);
            return new CarIcon.Builder(IconCompat.createWithBitmap(bmp)).build();
        }
        // Speaker-with-waves icon: opens spoken news (Play My News / National News).
        private CarIcon newsIcon(){
            Bitmap bmp=Bitmap.createBitmap(48,48,Bitmap.Config.ARGB_8888);
            Canvas canvas=new Canvas(bmp);
            Paint fill=new Paint(Paint.ANTI_ALIAS_FLAG);fill.setColor(Color.WHITE);
            android.graphics.Path speaker=new android.graphics.Path();
            speaker.moveTo(8,19);speaker.lineTo(15,19);speaker.lineTo(24,11);speaker.lineTo(24,37);
            speaker.lineTo(15,29);speaker.lineTo(8,29);speaker.close();
            canvas.drawPath(speaker,fill);
            Paint wave=new Paint(Paint.ANTI_ALIAS_FLAG);wave.setColor(Color.WHITE);
            wave.setStyle(Paint.Style.STROKE);wave.setStrokeWidth(3.5f);wave.setStrokeCap(Paint.Cap.ROUND);
            canvas.drawArc(new android.graphics.RectF(20,16,34,32),-50,100,false,wave);
            canvas.drawArc(new android.graphics.RectF(19,9,42,39),-50,100,false,wave);
            return new CarIcon.Builder(IconCompat.createWithBitmap(bmp)).build();
        }
        // Icon-only settings action keeps the host controls compact and legible.
        private CarIcon settingsIcon(){
            Bitmap bmp=Bitmap.createBitmap(48,48,Bitmap.Config.ARGB_8888);
            Canvas canvas=new Canvas(bmp);
            Paint gear=new Paint(Paint.ANTI_ALIAS_FLAG);
            gear.setColor(Color.WHITE);
            gear.setStyle(Paint.Style.STROKE);
            gear.setStrokeWidth(4.5f);
            gear.setStrokeCap(Paint.Cap.ROUND);
            for(int n=0;n<8;n++){
                double radians=Math.toRadians(n*45.);
                float cos=(float)Math.cos(radians),sin=(float)Math.sin(radians);
                canvas.drawLine(24+16*cos,24+16*sin,24+21*cos,24+21*sin,gear);
            }
            canvas.drawCircle(24,24,14,gear);
            canvas.drawCircle(24,24,5,gear);
            return new CarIcon.Builder(IconCompat.createWithBitmap(bmp)).build();
        }
        // The host decides whether icon actions sit beside or below each other.
        // Draw the information glyph directly, avoiding font-dependent Unicode.
        private CarIcon infoIcon(){
            Bitmap bmp=Bitmap.createBitmap(48,48,Bitmap.Config.ARGB_8888);
            Canvas canvas=new Canvas(bmp);
            Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
            paint.setColor(Color.WHITE);
            paint.setStrokeWidth(3.7f);
            paint.setStyle(Paint.Style.STROKE);
            canvas.drawCircle(24,24,18,paint);
            paint.setStyle(Paint.Style.FILL);
            canvas.drawCircle(24,15,2.4f,paint);
            canvas.drawRoundRect(22,21,26,35,2,2,paint);
            return new CarIcon.Builder(IconCompat.createWithBitmap(bmp)).build();
        }
        private void setFollow(boolean enabled){
            follow=enabled;
            if(enabled){
                renderer.recenter();
                startFollowing();
            }else renderer.disableFollow();
            invalidate();
        }
        @NonNull @Override public Template onGetTemplate() {
            // MapWithContentTemplate requires genuine pane content. The empty
            // pane introduced in v0.7.4 violates the host template contract and
            // can trigger "NewsWire has encountered an unexpected error" on Auto.
            // Keep one minimal valid row until a supported map-only weather
            // template is available. Do not disguise this as NavigationTemplate.
            // Android Auto requires this panel for weather map apps (WeatherWise is
            // listed differently). Use it for something useful instead of a blank box.
            // Kept to one short line; it grows only when an NWS warning covers your spot.
            String here=renderer.warningHere();
            Row.Builder line=new Row.Builder().setTitle(here!=null?"⚠ "+here:
                nationwide?"Nationwide radar":"Radar · "+chosen.id);
            if(here!=null)line.addText("You are inside this NWS warning area. Follow official guidance.");
            Pane status=new Pane.Builder().addRow(line.build()).build();
            PaneTemplate pane=new PaneTemplate.Builder(status).build();
            ActionStrip controls=new ActionStrip.Builder()
                .addAction(new Action.Builder(Action.PAN).setIcon(mapIcon("↔")).build())
                .addAction(new Action.Builder().setIcon(mapIcon("◎"))
                    .setOnClickListener(()->setFollow(true)).build())
                .addAction(new Action.Builder().setIcon(mapIcon("+"))
                    .setOnClickListener(renderer::zoomIn).build())
                .addAction(new Action.Builder().setIcon(mapIcon("−"))
                    .setOnClickListener(renderer::zoomOut).build())
                .build();
            MapController mapControls=new MapController.Builder()
                .setMapActionStrip(controls)
                .setPanModeListener(isPanning->{ if(isPanning)setFollow(false); })
                .build();
            ActionStrip settings=new ActionStrip.Builder()
                .addAction(new Action.Builder().setIcon(newsIcon())
                    .setOnClickListener(()->getScreenManager().push(
                        new NewsAudioScreen(getCarContext(),this))).build())
                .addAction(new Action.Builder().setIcon(settingsIcon())
                    .setOnClickListener(()->getScreenManager().push(
                        new RadarOptionsScreen(getCarContext(),this))).build())
                .addAction(new Action.Builder().setIcon(infoIcon())
                    .setOnClickListener(()->getScreenManager().push(
                        new RadarInfoScreen(getCarContext(),this))).build())
                .build();
            return new MapWithContentTemplate.Builder()
                .setContentTemplate(pane)
                .setMapController(mapControls)
                .setActionStrip(settings)
                .build();
        }
    }


    /** Spoken news from the radar app: Android Auto hides the separate audio entry. */
    private static final class NewsAudioScreen extends Screen {
        private final RadarScreen radar;
        NewsAudioScreen(CarContext context,RadarScreen radar){
            super(context);this.radar=radar;
            radar.newsView=this;radar.news.connect();
            getLifecycle().addObserver((androidx.lifecycle.LifecycleEventObserver)(source,event)->{
                if(event==Lifecycle.Event.ON_DESTROY&&radar.newsView==this)radar.newsView=null;
            });
        }
        @NonNull @Override public Template onGetTemplate(){
            CarNewsControl news=radar.news;
            ItemList.Builder items=new ItemList.Builder();
            items.addItem(new Row.Builder().setTitle("▶ Play My News")
                .addText("Local weather, NWS alerts and headlines")
                .setOnClickListener(()->{news.play(CarBriefingText.LOCAL);invalidate();}).build());
            items.addItem(new Row.Builder().setTitle("▶ National News")
                .addText("Top national headlines")
                .setOnClickListener(()->{news.play(CarBriefingText.NATIONAL);invalidate();}).build());
            // Same rows every time: Android Auto counts a change in row count as a new
            // screen, and too many of those in one session ends the app on the car.
            items.addItem(new Row.Builder().setTitle(news.playing()?"❚❚ Pause":"▶ Resume")
                .addText(news.playing()||news.paused()?news.title():"Nothing playing")
                .setOnClickListener(()->{news.pauseOrResume();invalidate();}).build());
            items.addItem(new Row.Builder().setTitle("■ Stop")
                .setOnClickListener(()->{news.stop();invalidate();}).build());
            items.addItem(new Row.Builder().setTitle("Status").addText(news.status()).build());
            return new ListTemplate.Builder().setSingleList(items.build())
                .setHeader(new Header.Builder().setTitle("NewsWire spoken news")
                    .setStartHeaderAction(Action.BACK).build()).build();
        }
    }

    // On-demand information screen opened by the ⓘ action beside settings.
    // Four short rows avoid cluttering the car display while driving.
    // The NWS status is UNKNOWN until the official point-based lookup runs.
    private static final class RadarInfoScreen extends Screen {
        private final RadarScreen radar;
        RadarInfoScreen(CarContext context,RadarScreen radar){
            super(context);this.radar=radar;
        }
        @NonNull @Override public Template onGetTemplate(){
            ItemList.Builder items=new ItemList.Builder();
            items.addItem(new Row.Builder().setTitle("NWS warning information")
                .addText("Tap to check active official alerts for your GPS location")
                .setOnClickListener(()->getScreenManager().push(
                    new SafetyDashboardScreen(getCarContext(),radar))).build());
            Location fix=radar.lastFix;
            boolean fresh=fix!=null&&fix.hasAccuracy()
                &&System.currentTimeMillis()-fix.getTime()<120000L;
            items.addItem(new Row.Builder()
                .setTitle(fresh?"GPS available":"GPS unavailable or stale")
                .addText(fresh
                    ?(radar.follow?"Following vehicle":"Map panning")+
                        " · Fix "+Math.max(0,(System.currentTimeMillis()-fix.getTime())/1000)+"s old"
                    :"Enable phone location; current position not confirmed")
                .build());
            items.addItem(new Row.Builder()
                .setTitle("Radar: "+radar.chosen.id)
                .addText((radar.nationwide?"National mosaic":"Local station")+
                    " · "+radar.productName()).build());
            String selectedStream=getCarContext()
                .getSharedPreferences("newswire-car-stream",Context.MODE_PRIVATE)
                .getString("title","");
            if(!selectedStream.isEmpty()){
                items.addItem(new Row.Builder()
                    .setTitle("Phone-selected: "+selectedStream)
                    .addText("Video plays on phone; standard Android Auto weather view cannot play videos")
                    .build());
            }
            items.addItem(new Row.Builder()
                .setTitle("Map: "+RadarRenderer.styleName(radar.mapStyle))
                .addText((radar.perspective3d?"3D driving view":"Flat view")+
                    " · Weather NOAA/NWS; not a route forecast").build());
            return new ListTemplate.Builder().setSingleList(items.build())
                .setHeader(new Header.Builder().setTitle("Map information")
                    .setStartHeaderAction(Action.BACK).build()).build();
        }
    }

    // Settings are a separate screen: the main radar map is no longer hidden
    // behind five interactive list rows.
    private static final class RadarOptionsScreen extends Screen{
        private final RadarScreen radar;
        RadarOptionsScreen(CarContext context,RadarScreen radar){super(context);this.radar=radar;}
        @NonNull @Override public Template onGetTemplate(){
            ItemList.Builder list=new ItemList.Builder();
            list.addItem(new Row.Builder().setTitle("Safety dashboard")
                .addText("GPS location, NWS warnings and refresh")
                .setOnClickListener(()->getScreenManager().push(
                    new SafetyDashboardScreen(getCarContext(),radar))).build());
            list.addItem(new Row.Builder()
                .setTitle("3D map perspective: "+(radar.perspective3d?"ON":"OFF"))
                .addText("Ford-inspired tilted road view, or flat 2D map")
                .setOnClickListener(()->{
                    radar.perspective3d=!radar.perspective3d;
                    radar.getCarContext().getSharedPreferences("newswave-car",Context.MODE_PRIVATE)
                        .edit().putBoolean("perspective_3d",radar.perspective3d).apply();
                    radar.renderer.setPerspective(radar.perspective3d);
                    invalidate();radar.invalidate();
                }).build());
            list.addItem(new Row.Builder()
                .setTitle("Map type: "+RadarRenderer.styleName(radar.mapStyle))
                .addText("Satellite, terrain, or road map")
                .setOnClickListener(()->getScreenManager().push(
                    new MapStyleScreen(getCarContext(),radar))).build());
            list.addItem(new Row.Builder().setTitle("Radar station: "+radar.chosen.id)
                .addText(radar.chosen.name)
                .setOnClickListener(()->getScreenManager().push(new StationScreen(
                    getCarContext(),radar,radar.stations,0))).build());
            list.addItem(new Row.Builder().setTitle("Layer: "+radar.productName())
                .addText("Tap to change NOAA weather radar product")
                .setOnClickListener(()->{radar.changeMode();invalidate();}).build());
            list.addItem(new Row.Builder().setTitle(radar.nationwide?"National radar":"Local radar")
                .addText("Switch radar coverage; keep current zoom")
                .setOnClickListener(()->{
                    radar.nationwide=!radar.nationwide;
                    radar.renderer.change(radar.chosen,radar.mode,radar.nationwide);
                    invalidate();radar.invalidate();
                }).build());
            list.addItem(new Row.Builder()
                .setTitle("NWS warning outlines: "+(radar.warningsEnabled?"ON":"OFF"))
                .addText("Tornado, severe storm, flood and winter warnings")
                .setOnClickListener(()->{
                    radar.warningsEnabled=!radar.warningsEnabled;
                    radar.renderer.setWarningVisibility(radar.warningsEnabled);
                    invalidate();radar.invalidate();
                }).build());
            list.addItem(new Row.Builder()
                .setTitle("Follow my location: "+(radar.follow?"ON":"OFF"))
                .addText("Keep the GPS position centered when moving")
                .setOnClickListener(()->{radar.setFollow(!radar.follow);invalidate();}).build());
            list.addItem(new Row.Builder().setTitle("Refresh radar and warnings")
                .addText("Recheck NOAA radar and NWS alerts")
                .setOnClickListener(()->{
                    radar.renderer.forceWarningsRefresh();radar.renderer.refresh();
                }).build());
            return new ListTemplate.Builder().setSingleList(list.build())
                .setHeader(new Header.Builder().setTitle("Radar options")
                    .setStartHeaderAction(Action.BACK).build()).build();
        }
    }

    /** Android Auto warning summary. Point-based NWS data; never a route prediction. */
    private static final class SafetyDashboardScreen extends Screen {
        private final RadarScreen radar;
        private final ExecutorService worker=Executors.newSingleThreadExecutor();
        private final android.os.Handler ui=new android.os.Handler(Looper.getMainLooper());
        private boolean disposed=false,loading=false,checked=false;
        private long checkedAt=0;
        private String message="No official warning data retrieved";
        private List<ActiveAlertData.Item> alerts=Collections.emptyList();
        SafetyDashboardScreen(CarContext context,RadarScreen radar){
            super(context);this.radar=radar;
            getLifecycle().addObserver((androidx.lifecycle.LifecycleEventObserver)(source,event)->{
                if(event==Lifecycle.Event.ON_DESTROY){disposed=true;worker.shutdownNow();}
            });
            refreshSafety();
        }
        private String driveAlertNote;
        /** Same opt-in as the phone switch, reachable from the car while parked or driving. */
        private void toggleStormAhead(){
            Context context=getCarContext();
            android.content.SharedPreferences prefs=context.getSharedPreferences(DriveWarningService.PREF,Context.MODE_PRIVATE);
            if(DriveWarningService.isRunning()){
                prefs.edit().putBoolean("enabled",false).apply();
                try{context.startService(new Intent(context,DriveWarningService.class).setAction(DriveWarningService.ACTION_STOP));}
                catch(Exception ignored){}
                driveAlertNote=null;invalidate();return;
            }
            if(context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED){
                driveAlertNote="Allow precise location for NewsWire on the phone first";invalidate();return;
            }
            prefs.edit().putBoolean("enabled",true).apply();
            try{
                context.startForegroundService(new Intent(context,DriveWarningService.class));
                driveAlertNote="Starting · listening for NWS warnings ahead";
            }catch(Exception blocked){
                prefs.edit().putBoolean("enabled",false).apply();
                Log.w(LOG,"Storm Ahead could not start from the car",blocked);
                driveAlertNote="Phone blocked the start · turn on Drive Alerts in NewsWire on the phone";
            }
            invalidate();
            ui.postDelayed(()->{if(!disposed){driveAlertNote=null;invalidate();}},4000);
        }
        private Location currentGps(){
            Location loc=radar.lastFix;
            if(loc==null||!loc.hasAccuracy()||loc.getAccuracy()>250||
                System.currentTimeMillis()-loc.getTime()>120000L)return null;
            return new Location(loc);
        }
        private void refreshSafety(){
            if(disposed||loading)return;
            final Location fix=currentGps();
            checked=false;checkedAt=0;alerts=Collections.emptyList();
            if(fix==null){message="No recent accurate GPS. Enable phone location.";invalidate();return;}
            loading=true;message="";invalidate();
            worker.execute(()->{
                try{
                    final ActiveAlertData.Result result=ActiveAlertData.load("",
                        fix.getLatitude(),fix.getLongitude());
                    ui.post(()->{
                        if(disposed)return;
                        loading=false;checked=true;checkedAt=result.fetchedAt;
                        alerts=result.items;message="";invalidate();
                    });
                }catch(Exception error){
                    Log.w(LOG,"Car NWS check unavailable",error);
                    ui.post(()->{
                        if(disposed)return;
                        loading=false;checked=false;alerts=Collections.emptyList();
                        message="NWS unavailable; warning status UNKNOWN. Use official alerts.";
                        invalidate();
                    });
                }
            });
        }
        @NonNull @Override public Template onGetTemplate(){
            ItemList.Builder items=new ItemList.Builder();
            final Location fix=currentGps();
            if(fix==null)items.addItem(new Row.Builder().setTitle("GPS unavailable")
                .addText("Allow location and refresh").build());
            else items.addItem(new Row.Builder().setTitle("Current GPS")
                .addText("Fix "+Math.max(0,(System.currentTimeMillis()-fix.getTime())/1000)+" sec old").build());
            if(loading)items.addItem(new Row.Builder().setTitle("Checking NWS warnings")
                .addText("Fetching official alerts for GPS position").build());
            else if(!checked)items.addItem(new Row.Builder().setTitle("Warning status: UNKNOWN")
                .addText(message).build());
            else{
                items.addItem(new Row.Builder().setTitle(alerts.isEmpty()?
                    "No active NWS alerts returned":alerts.size()+" NWS alerts")
                    .addText("Checked "+new java.text.SimpleDateFormat("h:mm a",Locale.US)
                        .format(new java.util.Date(checkedAt))+" · not a safety guarantee").build());
                for(int n=0;n<Math.min(3,alerts.size());n++){
                    ActiveAlertData.Item alert=alerts.get(n);
                    items.addItem(new Row.Builder().setTitle(alert.event)
                        .addText(alert.area+" · expires "+ActiveAlertData.time(alert.expires)).build());
                }
            }
            items.addItem(new Row.Builder().setTitle("Refresh NWS status")
                .addText("Check official alerts for current location")
                .setOnClickListener(this::refreshSafety).build());
            boolean stormAhead=DriveWarningService.isRunning();
            items.addItem(new Row.Builder()
                .setTitle(stormAhead?"Storm Ahead alerts: ON":"Storm Ahead alerts: OFF")
                .addText(driveAlertNote!=null?driveAlertNote:stormAhead?
                    "Spoken NWS warnings ahead, left or right · tap to turn off":
                    "Tap to hear NWS warnings ahead of you, left or right")
                .setOnClickListener(this::toggleStormAhead).build());
            return new ListTemplate.Builder().setSingleList(items.build())
                .setHeader(new Header.Builder().setTitle("Safety dashboard")
                    .setStartHeaderAction(Action.BACK).build()).build();
        }
    }

    /** Choose a background map; saved for every subsequent car session. */
    private static final class MapStyleScreen extends Screen {
        private final RadarScreen radar;
        MapStyleScreen(CarContext context,RadarScreen radar){super(context);this.radar=radar;}
        @NonNull @Override public Template onGetTemplate(){
            ItemList.Builder list=new ItemList.Builder();
            // Terrain was a washed-out white map; dark streets and satellite remain.
            for(String style:new String[]{"road","satellite"}){
                String display=RadarRenderer.styleName(style);
                list.addItem(new Row.Builder()
                    .setTitle((style.equals(radar.mapStyle)?"✓ ":"")+display)
                    .addText(style.equals("satellite")?"Aerial satellite imagery":
                        style.equals("terrain")?"Topographic terrain and contour detail":
                        "Roads, cities and road labels")
                    .setOnClickListener(()->{
                        radar.mapStyle=style;
                        radar.getCarContext().getSharedPreferences("newswave-car",Context.MODE_PRIVATE)
                            .edit().putString("map_style",style).apply();
                        radar.renderer.setMapStyle(style);
                        radar.invalidate();
                        getScreenManager().pop();
                    }).build());
            }
            return new ListTemplate.Builder().setSingleList(list.build())
                .setHeader(new Header.Builder().setTitle("Map type")
                    .setStartHeaderAction(Action.BACK).build()).build();
        }
    }
    private static final class StationScreen extends Screen {
        private final RadarScreen parent;
        private final List<Station> ordered;
        private final int page;
        StationScreen(CarContext c,RadarScreen owner,List<Station> all,int offset){
            super(c);parent=owner;page=offset;
            ordered=new ArrayList<>(all);
            Location loc=recentLocation(c);
            double lat=loc==null?34.93:loc.getLatitude(),lon=loc==null?-86.08:loc.getLongitude();
            // Closest first; convenient while traveling. Does not request permission on car.
            Collections.sort(ordered,Comparator.comparingDouble(s->sqDist(s,lat,lon)));
        }
        @NonNull @Override public Template onGetTemplate(){
            ItemList.Builder items=new ItemList.Builder();
            int end=Math.min(ordered.size(),page+6);
            for(int k=page;k<end;k++){
                Station s=ordered.get(k);
                items.addItem(new Row.Builder().setTitle(s.id+" · "+s.name)
                    .addText("NOAA Doppler radar")
                    .setOnClickListener(()->{parent.choose(s);getScreenManager().pop();}).build());
            }
            if(end<ordered.size()){
                items.addItem(new Row.Builder().setTitle("More radar stations  →")
                    .addText("Stations "+(end+1)+" – "+Math.min(end+6,ordered.size()))
                    .setOnClickListener(()->getScreenManager().push(new StationScreen(getCarContext(),parent,ordered,end))).build());
            }
            return new ListTemplate.Builder().setSingleList(items.build())
              .setHeader(new Header.Builder().setTitle("Choose radar station")
                 .setStartHeaderAction(Action.BACK).build()).build();
        }
    }

    private static final class RadarRenderer implements SurfaceCallback {
        private static final String USER_AGENT="NewsWire/0.7.20 (+https://github.com/sBranha/Software-Updates)";
        private static final long ROAD_CACHE_MS=7L*24*60*60*1000;
        private final File roadCacheDir;
        RadarRenderer(Context context,File cacheRoot){
            this.context=context;
            roadCacheDir=new File(cacheRoot,"newswire-road-tiles-v2");
            if(!roadCacheDir.isDirectory() && !roadCacheDir.mkdirs())
                Log.w(LOG,"Road tile cache unavailable");
        }
        private volatile boolean disposed=false;
        private final Context context;

        // ---- Vector (GPU) map: smooth like WeatherWise; classic bitmap map is the fallback ----
        private GlCarMap gl;
        private volatile boolean glActive=false,glFailed=false;
        private int cmdId=0;private double cmdLat=Double.NaN,cmdLon=Double.NaN;private int cmdZoom=-1;
        /** Remember a one-off camera move for the vector map (MapLibre zoom = classic zoom - 1). */
        private void command(int classicZoom,double lat,double lon){
            synchronized(lock){cmdId++;cmdZoom=classicZoom;cmdLat=lat;cmdLon=lon;}
        }
        private void pushState(){
            GlCarMap map=gl;if(map==null||!glActive)return;
            try{
                org.json.JSONObject o=new org.json.JSONObject();
                synchronized(lock){
                    o.put("style",mapStyle);o.put("persp",perspective3d);o.put("follow",followGps);
                    o.put("warnOn",warningsOn);
                    if(userLat!=null&&userLon!=null){
                        org.json.JSONObject u=new org.json.JSONObject();
                        u.put("lat",userLat);u.put("lon",userLon);
                        if(userBearing!=null)u.put("heading",(double)userBearing);
                        o.put("user",u);
                    }
                    org.json.JSONObject r=new org.json.JSONObject();
                    r.put("national",usa);r.put("station",station.id);r.put("product",product);
                    o.put("radar",r);
                    if(cmdId>0){
                        org.json.JSONObject c=new org.json.JSONObject();
                        c.put("id",cmdId);c.put("z",Math.max(2,cmdZoom-1));
                        if(!Double.isNaN(cmdLat)){c.put("lat",cmdLat);c.put("lon",cmdLon);}
                        o.put("cmd",c);
                    }
                }
                map.state(o.toString());
            }catch(org.json.JSONException ignored){}
        }
        /** Event name of a warning polygon covering the driver, or null. */
        String warningHere(){
            WeatherWarningOverlay.Snapshot snap=warnings;
            Double la,lo;synchronized(lock){la=userLat;lo=userLon;}
            if(snap==null||la==null||lo==null||!warningsOn)return null;
            String best=null;int bestRank=99;
            for(WeatherWarningOverlay.Area area:snap.areas){
                for(double[][] ring:area.rings){
                    boolean inside=false;
                    for(int i=0,j=ring.length-1;i<ring.length;j=i++){
                        double xi=ring[i][0],yi=ring[i][1],xj=ring[j][0],yj=ring[j][1];
                        if((yi>la)!=(yj>la)&&lo<(xj-xi)*(la-yi)/(yj-yi)+xi)inside=!inside;
                    }
                    if(inside){
                        int rank=area.event.startsWith("Tornado")?0:area.event.contains("Flash Flood")?1:2;
                        if(rank<bestRank){best=area.event;bestRank=rank;}
                        break;
                    }
                }
            }
            return best;
        }
        Runnable onWarnings;
        private void pushWarnings(){
            GlCarMap map=gl;WeatherWarningOverlay.Snapshot snap=warnings;
            if(map==null||!glActive||snap==null)return;
            try{
                org.json.JSONArray features=new org.json.JSONArray();
                for(WeatherWarningOverlay.Area area:snap.areas){
                    org.json.JSONArray polygons=new org.json.JSONArray();
                    for(double[][] ring:area.rings){
                        org.json.JSONArray coords=new org.json.JSONArray();
                        for(double[] point:ring)coords.put(new org.json.JSONArray().put(point[0]).put(point[1]));
                        polygons.put(new org.json.JSONArray().put(coords));
                    }
                    org.json.JSONObject feature=new org.json.JSONObject()
                        .put("type","Feature")
                        .put("properties",new org.json.JSONObject()
                            .put("color",String.format(Locale.US,"#%06X",0xFFFFFF&area.outline))
                            .put("event",area.event))
                        .put("geometry",new org.json.JSONObject().put("type","MultiPolygon").put("coordinates",polygons));
                    features.put(feature);
                }
                map.warnings(new org.json.JSONObject().put("type","FeatureCollection").put("features",features).toString());
            }catch(org.json.JSONException ignored){}
        }
        private android.content.SharedPreferences carPrefs(){
            return context.getSharedPreferences("newswave-car",Context.MODE_PRIVATE);
        }
        private void startVectorMap(SurfaceContainer c){
            if(glFailed||gl!=null)return;
            // After two failed car sessions in a row, go straight to the classic map
            // for a day instead of making the driver wait on a black screen again.
            android.content.SharedPreferences prefs=carPrefs();
            if(prefs.getInt("gl_failures",0)>=2&&System.currentTimeMillis()-prefs.getLong("gl_failed_at",0)<24L*60*60*1000){
                glFailed=true;return;
            }
            GlCarMap map=new GlCarMap(context,new GlCarMap.Listener(){
                @Override public void ready(){
                    glActive=true;carPrefs().edit().putInt("gl_failures",0).apply();
                    pushState();pushWarnings();
                }
                @Override public void failed(String reason){
                    android.content.SharedPreferences p=carPrefs();
                    p.edit().putInt("gl_failures",p.getInt("gl_failures",0)+1)
                        .putLong("gl_failed_at",System.currentTimeMillis()).apply();
                    // Keep driving with the classic map for the rest of this car session.
                    glFailed=true;glActive=false;gl=null;
                    synchronized(lock){revision++;}
                    display();refresh();
                }
            });
            gl=map;
            if(!map.start(c.getSurface(),c.getWidth(),c.getHeight(),c.getDpi())){gl=null;glFailed=true;}
        }
        private void stopVectorMap(){
            GlCarMap map=gl;gl=null;glActive=false;
            if(map!=null)map.release();
        }
        private final ExecutorService executor=Executors.newSingleThreadExecutor();
        private final ExecutorService tileWorkers=Executors.newFixedThreadPool(6);
        private final ExecutorService warningExecutor=Executors.newSingleThreadExecutor();
        private volatile WeatherWarningOverlay.Snapshot warnings=null;
        private long lastWarningRequest=0;
        private boolean warningsOn=true;
        private boolean followGps=true;
        private double manualLat=Double.NaN,manualLon=Double.NaN;
        private static final int DRIVE_ZOOM=17; // User screenshot #3: tight nearby streets/turns; two zoom steps closer than v0.7.12.
        private int zoom=DRIVE_ZOOM; // Close, heading-up 3D driving follow view by default.
        private int lastDisplayedZoom=DRIVE_ZOOM;
        private double lastDisplayedLat=Double.NaN, lastDisplayedLon=Double.NaN;
        private String mapStyle="satellite";
        private boolean perspective3d=true;
        static String styleName(String style){
            if("road".equals(style))return "Street Map";
            if("terrain".equals(style))return "Terrain";
            return "Satellite";
        }
        void setMapStyle(String style){
            if("terrain".equals(style))style="road";
            if(!"road".equals(style)&&!"satellite".equals(style))style="satellite";
            synchronized(lock){mapStyle=style;}
            refresh();
        }
        void setPerspective(boolean on){
            synchronized(lock){perspective3d=on;}
            refresh();
        }
        private final Map<String,Bitmap> cache=new LinkedHashMap<String,Bitmap>(120,.75f,true){
            @Override protected boolean removeEldestEntry(Map.Entry<String,Bitmap> eldest){return size()>120;}
        };
        private Surface surface;
        private int width=1024,height=600,revision=0;
        private Station station=new Station("KHTX","Huntsville, AL",34.93056,-86.08361);
        private String product="SR_BREF";private boolean usa=false;
        private Bitmap finished;
        private Double userLat=null,userLon=null;
        private Float userBearing=null;
        void setPosition(double latitude,double longitude,float bearing,
                         float accuracy,boolean stationary){
            boolean redraw=true;
            synchronized(lock){
                double oldLat=userLat==null?Double.NaN:userLat;
                double oldLon=userLon==null?Double.NaN:userLon;
                Float oldBearing=userBearing;
                if(stationary && userLat!=null && userLon!=null){
                    float[] displacement=new float[1];
                    Location.distanceBetween(userLat,userLon,latitude,longitude,displacement);
                    // Avoid creeping/rotating across the road while parked.
                    if(displacement[0] < Math.max(9f,Math.min(25f,accuracy*.6f))){
                        latitude=userLat;longitude=userLon;
                    }
                }
                userLat=latitude;userLon=longitude;
                if(Float.isFinite(bearing)){
                    float course=(bearing%360f+360f)%360f;
                    if(userBearing==null)userBearing=course;
                    else {
                        float difference=(course-userBearing+540f)%360f-180f;
                        // Smooth ordinary GPS noise but turn quickly on real bends.
                        float alpha=Math.abs(difference)>50f?0.85f:0.45f;
                        userBearing=(userBearing+alpha*difference+360f)%360f;
                    }
                }
                // Invalid or stationary fixes never clear the last good heading.
                if(!Double.isNaN(oldLat) && !Double.isNaN(oldLon)){
                    float[] drift=new float[1];
                    Location.distanceBetween(oldLat,oldLon,userLat,userLon,drift);
                    float angular=oldBearing==null || userBearing==null ? 0f :
                         Math.abs((userBearing-oldBearing+540f)%360f-180f);
                    // Avoid re-downloading imagery for sub-pixel GPS movement
                    // when the driver is stopped or cruising straight.
                    redraw=drift[0]>=5f || angular>=2f;
                }
            }
            if(redraw)refresh();
        }
        void disableFollow(){synchronized(lock){followGps=false;}}
        void focusStation(Station s){
            synchronized(lock){
                followGps=false;manualLat=s.lat;manualLon=s.lon;
                zoom=7;
            }
            command(7,s.lat,s.lon);
            refresh();
        }
        void recenter(){
            synchronized(lock){
                followGps=true;manualLat=Double.NaN;manualLon=Double.NaN;
                // Recenter restores the same close 3D driving scale as launch.
                // Keep manual zoom-out available for wider radar coverage.
                zoom=DRIVE_ZOOM;
            }
            command(DRIVE_ZOOM,Double.NaN,Double.NaN);
            refresh();
        }
        void zoomIn(){setZoom(1);}
        void zoomOut(){setZoom(-1);}

        // ---- Smooth zoom (WeatherWise-style) ----
        // The last fully drawn map is scaled on screen right away and glides to the
        // new size, then sharp tiles and radar for the new zoom replace it. Pinch
        // follows the fingers continuously and snaps to the nearest level on release.
        private final android.os.Handler animator=new android.os.Handler(android.os.Looper.getMainLooper());
        private volatile float shownScale=1f;   // on-screen scale of `finished`
        // A wider, two-levels-out map kept underneath so zooming out never shows empty space.
        private volatile Bitmap wide;private volatile int wideZoom=-1;
        private final ExecutorService wideExecutor=Executors.newSingleThreadExecutor();
        private final java.util.concurrent.atomic.AtomicBoolean widePending=new java.util.concurrent.atomic.AtomicBoolean();
        private float pinchScale=1f;            // live, uncommitted pinch factor
        private long animationStart;private float animationFrom=1f,animationTo=1f;
        private static final long ZOOM_ANIMATION_MS=240;
        private final Runnable animationFrame=new Runnable(){
            @Override public void run(){
                if(disposed)return;
                float t=Math.min(1f,(android.os.SystemClock.uptimeMillis()-animationStart)/(float)ZOOM_ANIMATION_MS);
                float eased=1f-(1f-t)*(1f-t)*(1f-t); // ease-out cubic
                // Interpolate in log space so zoom in and out feel equally even.
                shownScale=(float)Math.exp(Math.log(animationFrom)+(Math.log(animationTo)-Math.log(animationFrom))*eased);
                display();
                if(t<1f)animator.postDelayed(this,16);
            }
        };
        private final Runnable commitPinch=new Runnable(){
            @Override public void run(){
                int delta;
                synchronized(lock){
                    delta=(int)Math.round(Math.log(pinchScale)/Math.log(2));
                    pinchScale=1f;
                    zoom=Math.max(3,Math.min(17,zoom+delta));
                }
                animateToCurrentZoom();
                scheduleRender();
            }
        };
        private final Runnable deferredRender=this::refresh;
        private float targetScale(){
            synchronized(lock){return (float)Math.pow(2,zoom-lastDisplayedZoom)*pinchScale;}
        }
        private void animateToCurrentZoom(){
            animator.removeCallbacks(animationFrame);
            animationFrom=shownScale;animationTo=targetScale();
            animationStart=android.os.SystemClock.uptimeMillis();
            animator.post(animationFrame);
        }
        /** Several quick taps or a pinch download tiles once, for the final zoom. */
        private void scheduleRender(){
            animator.removeCallbacks(deferredRender);
            animator.postDelayed(deferredRender,260);
        }
        private void setZoom(int delta){
            if(glActive&&gl!=null){gl.zoomBy(delta);return;}
            synchronized(lock){
                int next=Math.max(3,Math.min(17,zoom+delta));
                if(next==zoom)return;
                zoom=next;
            }
            animateToCurrentZoom();
            scheduleRender();
        }
        @Override public void onScale(float x,float y,float factor){
            if(!Float.isFinite(factor)||factor<=0)return;
            if(glActive&&gl!=null){gl.scaleBy(factor,x,y);return;}
            synchronized(lock){
                // Keep the live pinch inside the zoom limits.
                double min=Math.pow(2,3-zoom),max=Math.pow(2,17-zoom);
                pinchScale=(float)Math.max(min,Math.min(max,pinchScale*factor));
            }
            animator.removeCallbacks(animationFrame);
            shownScale=targetScale();
            display();
            animator.removeCallbacks(commitPinch);
            animator.postDelayed(commitPinch,180);
        }
        @Override public void onFling(float vx,float vy){
            if(glActive&&gl!=null){
                synchronized(lock){followGps=false;}
                pushState();gl.fling(vx,vy);
            }
        }
        @Override public void onScroll(float dx,float dy){
            if(glActive&&gl!=null){
                boolean wasFollowing;synchronized(lock){wasFollowing=followGps;followGps=false;}
                if(wasFollowing)pushState();
                gl.panBy(dx,dy);
                return;
            }
            synchronized(lock){
                int z=zoom;
                double centerLat=followGps&&userLat!=null?userLat:
                    Double.isNaN(manualLat)?station.lat:manualLat;
                double centerLon=followGps&&userLon!=null?userLon:
                    Double.isNaN(manualLon)?station.lon:manualLon;
                // Pan gestures are in screen coordinates. Convert back to
                // geographic coordinates when the driving map is heading-up.
                float worldX=dx,worldY=dy;
                if(followGps&&userBearing!=null){
                    double rad=Math.toRadians(userBearing);
                    worldX=(float)(Math.cos(rad)*dx-Math.sin(rad)*dy);
                    worldY=(float)(Math.sin(rad)*dx+Math.cos(rad)*dy);
                }
                double px=mx(centerLon,z)+worldX;
                double py=my(centerLat,z)+worldY;
                px=Math.max(0,Math.min(256*(1<<z),px));
                py=Math.max(0,Math.min(256*(1<<z),py));
                manualLat=lat(py,z);manualLon=lon(px,z);
                followGps=false;
            }
            refresh();
        }
        void setWarningVisibility(boolean visible){
            synchronized(lock){warningsOn=visible;}
            if(visible)forceWarningsRefresh();else refresh();
        }
        void forceWarningsRefresh(){
            synchronized(lock){lastWarningRequest=0;}
            fetchWarningsIfDue();
        }
        private void fetchWarningsIfDue(){
            synchronized(lock){
                if(disposed||!warningsOn||System.currentTimeMillis()-lastWarningRequest<WeatherWarningOverlay.REFRESH_MS)
                    return;
                lastWarningRequest=System.currentTimeMillis();
            }
            try{warningExecutor.execute(()->{
                if(disposed)return;
                warnings=WeatherWarningOverlay.fetch(warnings);
                Runnable changed=onWarnings;if(changed!=null)animator.post(changed);
                if(glActive){animator.post(this::pushWarnings);return;}
                refresh();
            });}catch(java.util.concurrent.RejectedExecutionException ignored){}

        }
        private final Object lock=new Object();
        void change(Station s,String p,boolean national){
            synchronized(lock){
                station=s;product=p;usa=national;
                // Switching nearest radar stations must not zoom a moving map out.
                int before=zoom;
                if(!followGps && national && zoom>5)zoom=4;
                if(!followGps && !national && zoom<5)zoom=7;
                revision++;
                if(zoom!=before){cmdId++;cmdZoom=zoom;cmdLat=Double.NaN;cmdLon=Double.NaN;}
            }
            refresh();
        }
        void close(){
            synchronized(lock){disposed=true;revision++;surface=null;}
            stopVectorMap();
            animator.removeCallbacksAndMessages(null);
            wideExecutor.shutdownNow();
            executor.shutdownNow();tileWorkers.shutdownNow();warningExecutor.shutdownNow();
        }
        void refresh(){
            if(disposed)return;
            fetchWarningsIfDue();
            if(glActive){pushState();return;}
            final Station s;final String p;final boolean national;final int rev,w,h,z;
            final boolean auto,drawWarnings,tiltRoads;
            final String selectedStyle;
            final double mLat,mLon;
            synchronized(lock){
                s=station;p=product;rev=++revision;
                w=width;h=height;z=zoom;
                // One station covers ~140 miles. Zoomed out to a region or the whole
                // country, a single-station image is a small square; use the mosaic.
                national=usa||z<=6;
                auto=followGps;drawWarnings=warningsOn;tiltRoads=perspective3d;
                mLat=manualLat;mLon=manualLon;
                selectedStyle=mapStyle;
            }
            try{executor.execute(()->{
                synchronized(lock){if(disposed||rev!=revision)return;}
                render(s,p,national,rev,Math.max(480,w),Math.max(320,h),
                       z,auto,mLat,mLon,drawWarnings,selectedStyle,tiltRoads);
            });}catch(java.util.concurrent.RejectedExecutionException ignored){}

        }
        @Override public void onSurfaceAvailable(@NonNull SurfaceContainer c){
            synchronized(lock){if(disposed)return;surface=c.getSurface();width=c.getWidth();height=c.getHeight();}
            startVectorMap(c);
            if(gl!=null)return; // the vector map owns the surface now
            display();refresh();
        }
        @Override public void onSurfaceDestroyed(@NonNull SurfaceContainer c){
            stopVectorMap();
            synchronized(lock){surface=null;}
            // The Surface belongs to the car host. Do not retain it after destruction.
        }
        @Override public void onVisibleAreaChanged(@NonNull Rect area) {}
        @Override public void onStableAreaChanged(@NonNull Rect area) {}
        private static double mx(double lon,int z){return (lon+180.)/360.*256*(1<<z);}
        private static double my(double lat,int z){
            double r=Math.toRadians(Math.max(-85.,Math.min(85.,lat)));
            return (1-Math.log(Math.tan(r)+1/Math.cos(r))/Math.PI)/2*256*(1<<z);
        }
        private static double lon(double x,int z){return x/(256*(1<<z))*360-180;}
        private static double lat(double y,int z){
            return Math.toDegrees(Math.atan(Math.sinh(Math.PI*(1-2*y/(256*(1<<z))))));
        }
        private Bitmap download(String address){
            HttpURLConnection connection=null;
            try{
                connection=(HttpURLConnection)new URL(address).openConnection();
                connection.setConnectTimeout(9000);
                connection.setReadTimeout(13000);
                connection.setRequestProperty("User-Agent",USER_AGENT);
                connection.setRequestProperty("Accept","image/png,image/*;q=0.8");
                if(connection.getResponseCode()!=200)return null;
                try(InputStream stream=connection.getInputStream()){return BitmapFactory.decodeStream(stream);}
            }catch(Exception e){Log.w(LOG,"Weather tile unavailable: "+e.getMessage());return null;}
            finally{if(connection!=null)connection.disconnect();}
        }
        // The public OSM tile service requires attribution, an identifiable
        // User-Agent and a seven-day local cache. Fetch only visible tiles.
        private Bitmap osmRoadTile(int x,int y,int z){
            File file=new File(roadCacheDir,z+"-"+x+"-"+y+".png");
            if(file.isFile()){
                if(System.currentTimeMillis()-file.lastModified()<ROAD_CACHE_MS){
                    Bitmap saved=BitmapFactory.decodeFile(file.getAbsolutePath());
                    if(saved!=null)return saved;
                }
                if(!file.delete())Log.w(LOG,"Old road tile could not be removed");
            }
            Bitmap image=download("https://tile.openstreetmap.org/"+z+"/"+x+"/"+y+".png");
            if(image!=null && roadCacheDir.isDirectory()){
                try(FileOutputStream stream=new FileOutputStream(file)){
                    if(!image.compress(Bitmap.CompressFormat.PNG,100,stream)){
                        Log.w(LOG,"Road tile cache write failed");
                        if(!file.delete())Log.w(LOG,"Failed cache file cleanup");
                    }
                }catch(Exception ex){Log.w(LOG,"Road tile cache unavailable",ex);}
            }
            return image;
        }
        private Bitmap tile(int x,int y,int z,String style){
            String key=style+"/"+z+"/"+x+"/"+y;
            synchronized(cache){Bitmap cached=cache.get(key);if(cached!=null&&!cached.isRecycled())return cached;}
            if(x<0||y<0||y>=(1<<z)||x>=(1<<z))return null;
            Bitmap b;
            if("places".equals(style)||"transport".equals(style)){
                // Esri's TRANSPARENT reference map tiles sit ABOVE the rain.
                // They keep cities, road names and highways readable without
                // washing out precipitation. Never draw an opaque tile here.
                String reference="places".equals(style)?"World_Boundaries_and_Places":
                    "World_Transportation";
                b=download("https://services.arcgisonline.com/ArcGIS/rest/services/"
                    +"Reference/"+reference+"/MapServer/tile/"+z+"/"+y+"/"+x);
                if(b!=null&&!isTransparentReference(b))b=null;
            }else if("road".equals(style)){
                b=osmRoadTile(x,y,z);
                // A single provider outage or HTTP throttling must not leave
                // the driver looking at an empty colored weather surface.
                // Esri is already credited in the map attribution.
                if(b==null)b=download("https://server.arcgisonline.com/ArcGIS/rest/services/"
                    +"World_Street_Map/MapServer/tile/"+z+"/"+y+"/"+x);
            }
            else {
                String service="terrain".equals(style)?"World_Topo_Map":"World_Imagery";
                String server="https://services.arcgisonline.com/ArcGIS/rest/services/"+service
                    +"/MapServer/tile/"+z+"/"+y+"/"+x;
                b=download(server);
                if(b==null)b=osmRoadTile(x,y,z);
            }
            if(b!=null){synchronized(cache){cache.put(key,b);}}
            return b;
        }
        /**
         * Fail closed if a reference provider returns a missing-tile placeholder
         * or an opaque response. Reference tiles should contain transparent
         * pixels; otherwise they could cover rain and create a false clear sky.
         */
        private static boolean isTransparentReference(Bitmap image){
            if(image==null||image.isRecycled()||!image.hasAlpha())return false;
            int transparent=0,total=0;
            int sx=Math.max(1,image.getWidth()/16);
            int sy=Math.max(1,image.getHeight()/16);
            for(int y=sy/2;y<image.getHeight();y+=sy){
                for(int x=sx/2;x<image.getWidth();x+=sx){
                    total++;
                    if(Color.alpha(image.getPixel(x,y))<80)transparent++;
                }
            }
            return total>0 && transparent>=total*.15f;
        }
        /**
         * Render transparent road and city labels above the NOAA raster,
         * using the identical tile grid/transform as the underlying map.
         * The bitmap canvas already carries the GPS rotation and 3D tilt.
         */
        private void drawReferenceTiles(Canvas canvas,ArrayList<int[]> grid,
                ArrayList<Future<Bitmap>> jobs,double mapLeft,double mapTop,int rev){
            Paint referencePaint=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
            for(int n=0;n<jobs.size();n++){
                synchronized(lock){
                    if(rev!=revision){
                        for(Future<Bitmap> pending:jobs)pending.cancel(true);
                        return;
                    }
                }
                try{
                    Bitmap tile=jobs.get(n).get(10,java.util.concurrent.TimeUnit.SECONDS);
                    if(tile!=null && !tile.isRecycled()){
                        int[] xy=grid.get(n);
                        canvas.drawBitmap(tile,(float)(xy[0]*256-mapLeft),
                            (float)(xy[1]*256-mapTop),referencePaint);
                    }
                }catch(Exception error){
                    jobs.get(n).cancel(true);
                    Log.w(LOG,"Car map reference overlay unavailable: "+error.getMessage());
                }
            }
        }
        /**
         * A valid transparent NOAA radar image can be laid over roads.
         * Some station WMS responses contain opaque blue rectangular no-data
         * blocks; these are NOT weather, and must never hide the basemap.
         */
        private static boolean suspiciousRadarOverlay(Bitmap image){
            if(image==null || image.isRecycled())return true;
            int samples=0,cyanOrBlue=0,largestSolidBand=0;
            java.util.HashMap<Integer,Integer> colorBuckets=new java.util.HashMap<>();
            int sx=Math.max(1,image.getWidth()/44);
            int sy=Math.max(1,image.getHeight()/28);
            for(int y=sy/2;y<image.getHeight();y+=sy){
                for(int x=sx/2;x<image.getWidth();x+=sx){
                    int pixel=image.getPixel(x,y);
                    int alpha=Color.alpha(pixel),r=Color.red(pixel),
                        g=Color.green(pixel),b=Color.blue(pixel);
                    samples++;
                    boolean blue=b>110 && b>r*1.3f && b>g*1.12f && r<145;
                    boolean cyan=g>125 && b>110 && g>r*1.28f &&
                        b>r*1.25f && b>=g*.68f && r<155;
                    if(alpha>=200 && (blue||cyan)){
                        cyanOrBlue++;
                        int colorKey=((r>>5)<<6)|((g>>5)<<3)|(b>>5);
                        int count=colorBuckets.containsKey(colorKey)?
                            colorBuckets.get(colorKey)+1:1;
                        colorBuckets.put(colorKey,count);
                        largestSolidBand=Math.max(largestSolidBand,count);
                    }
                }
            }
            // Only reject near-uniform opaque 'no data' blue/teal sheets.
            // Real rain can have extensive blue/green regions, but varied
            // intensities and transparency; rejecting by color area alone
            // would incorrectly remove widespread storms.
            return samples>0 && cyanOrBlue>samples*.72f &&
                largestSolidBand>samples*.58f;
        }
        private void render(Station s,String p,boolean national,int rev,int w,int h,
                            int z,boolean auto,double manualLatitude,double manualLongitude,
                            boolean drawWarnings,String style,boolean perspective){
            render(s,p,national,rev,w,h,z,auto,manualLatitude,manualLongitude,drawWarnings,style,perspective,false);
        }
        private void render(Station s,String p,boolean national,int rev,int w,int h,
                            int z,boolean auto,double manualLatitude,double manualLongitude,
                            boolean drawWarnings,String style,boolean perspective,boolean basemapOnly){
            Bitmap out=null;
            try{
                Double gLat,gLon;Float bearing;
                synchronized(lock){gLat=userLat;gLon=userLon;bearing=userBearing;}
                double centerLat=auto&&gLat!=null?gLat:!Double.isNaN(manualLatitude)?manualLatitude:(national?39.0:s.lat);
                double centerLon=auto&&gLon!=null?gLon:!Double.isNaN(manualLongitude)?manualLongitude:(national?-98.0:s.lon);
                boolean headingUp=auto && gLat!=null && bearing!=null;
                float degrees=headingUp?bearing:0f;
                float anchorX=w*.5f,anchorY=auto?h*.67f:h*.5f;
                double x0=mx(centerLon,z)-anchorX,y0=my(centerLat,z)-anchorY;

                // Rotate the entire weather map (roads, radar and warning boundaries),
                // not just the position arrow. Cover all corners after rotation.
                // For a perspective projection, sample beyond the horizon's visible
                // rectangle. The source trapezoid maps onto the full car display.
                boolean drivingPerspective=perspective&&auto&&gLat!=null;
                float left=drivingPerspective?-w*.34f:0f;
                float top=drivingPerspective?-h*.28f:0f;
                float right=drivingPerspective?w*1.34f:w;
                float bottom=h;
                if(headingUp){
                    double radians=Math.toRadians(degrees);
                    double cs=Math.cos(radians),sn=Math.sin(radians);
                    float minX=Float.MAX_VALUE,minY=Float.MAX_VALUE;
                    float maxX=-Float.MAX_VALUE,maxY=-Float.MAX_VALUE;
                    float[] corners={left,top,right,top,right,bottom,left,bottom};
                    for(int i=0;i<corners.length;i+=2){
                        double dx=corners[i]-anchorX,dy=corners[i+1]-anchorY;
                        float ux=(float)(anchorX+cs*dx-sn*dy);
                        float uy=(float)(anchorY+sn*dx+cs*dy);
                        minX=Math.min(minX,ux);maxX=Math.max(maxX,ux);
                        minY=Math.min(minY,uy);maxY=Math.max(maxY,uy);
                    }
                    left=(float)Math.floor(minX)-3;
                    top=(float)Math.floor(minY)-3;
                    right=(float)Math.ceil(maxX)+3;
                    bottom=(float)Math.ceil(maxY)+3;
                }
                int mapWidth=(int)Math.ceil(right-left),mapHeight=(int)Math.ceil(bottom-top);
                double mapLeft=x0+left,mapTop=y0+top;

                out=Bitmap.createBitmap(w,h,Bitmap.Config.ARGB_8888);
                Canvas canvas=new Canvas(out);
                canvas.drawColor(Color.rgb(13,26,39));
                Paint brush=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
                // Darken only the street basemap tiles; radar colors and warning
                // polygons must remain true to the official hazard products.
                // Color matrix transforms OSM's light tiles to a dark neutral
                // palette while retaining bright road names and route boundaries.
                Paint streetBrush=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
                if("road".equals(style)){
                    streetBrush.setColorFilter(new android.graphics.ColorMatrixColorFilter(
                        new float[]{
                            -.15945f,-.53640f,-.05415f,0f,218f,
                            -.16583f,-.55786f,-.05631f,0f,225f,
                            -.17221f,-.57931f,-.05848f,0f,236f,
                            0f,0f,0f,1f,0f
                        }));
                }
                // Android Canvas supports a real four-corner projective transform.
                // This is a tilted raster view, NOT 3D buildings or Ford's maps.
                Matrix tilt=null;
                if(drivingPerspective){
                    tilt=new Matrix();
                    float[] source={-w*.34f,-h*.28f,w*1.34f,-h*.28f,w,h,0,h};
                    float[] target={0,0,w,0,w,h,0,h};
                    if(!tilt.setPolyToPoly(source,0,target,0,4))tilt=null;
                }
                canvas.save();
                if(tilt!=null)canvas.concat(tilt);
                if(headingUp)canvas.rotate(-degrees,anchorX,anchorY);
                canvas.translate(left,top);

                int tx0=(int)Math.floor(mapLeft/256),tx1=(int)Math.floor((mapLeft+mapWidth-1)/256);
                int ty0=(int)Math.floor(mapTop/256),ty1=(int)Math.floor((mapTop+mapHeight-1)/256);
                ArrayList<Future<Bitmap>> pendingTiles=new ArrayList<>();
                ArrayList<int[]> grid=new ArrayList<>();
                for(int ty=ty0;ty<=ty1;ty++){
                    for(int tx=tx0;tx<=tx1;tx++){
                        final int px=tx,py=ty;
                        grid.add(new int[]{tx,ty});
                        pendingTiles.add(tileWorkers.submit(()->tile(px,py,z,style)));
                    }
                }
                int tilesDrawn=0;
                for(int n=0;n<pendingTiles.size();n++){
                    synchronized(lock){
                        if(rev!=revision){
                            for(Future<Bitmap> job:pendingTiles)job.cancel(true);
                            out.recycle();return;
                        }
                    }
                    try{
                        Bitmap t=pendingTiles.get(n).get(15,java.util.concurrent.TimeUnit.SECONDS);
                        int[] txy=grid.get(n);
                        if(t!=null){
                            canvas.drawBitmap(t,(float)(txy[0]*256-mapLeft),
                                (float)(txy[1]*256-mapTop),
                                "road".equals(style)?streetBrush:brush);
                            tilesDrawn++;
                        }
                    }catch(Exception err){
                        pendingTiles.get(n).cancel(true);
                        Log.w(LOG,"Map tile unavailable: "+err.getMessage());
                    }
                }
                if(basemapOnly){
                    canvas.restore();
                    synchronized(lock){if(rev!=revision||tilesDrawn==0){out.recycle();return;}}
                    // Not recycled: the screen may be drawing the old one right now.
                    wide=out;wideZoom=z;out=null;
                    display();
                    return;
                }
                // New zoom level: show the fresh street map right away; radar follows.
                boolean zoomChanged;synchronized(lock){zoomChanged=z!=lastDisplayedZoom;}
                if(zoomChanged&&tilesDrawn>0){
                    try{
                        Bitmap early=out.copy(Bitmap.Config.ARGB_8888,false);
                        synchronized(lock){
                            if(rev==revision){
                                finished=early;lastDisplayedZoom=z;
                                shownScale=(float)Math.pow(2,zoom-z)*pinchScale;
                            }else early.recycle();
                        }
                        animator.removeCallbacks(animationFrame);
                        display();
                    }catch(OutOfMemoryError memory){Log.w(LOG,"Early map frame skipped");}
                }
                // Begin loading reference tiles while the NOAA mosaic loads.
                // Draw them only AFTER radar, so map labels remain crisp on top.
                ArrayList<Future<Bitmap>> transportReference=new ArrayList<>();
                ArrayList<Future<Bitmap>> placeReference=new ArrayList<>();
                for(int[] xy:grid){
                    final int x=xy[0],y=xy[1];
                    transportReference.add(tileWorkers.submit(
                        ()->tile(x,y,z,"transport")));
                    placeReference.add(tileWorkers.submit(
                        ()->tile(x,y,z,"places")));
                }
                double west=lon(mapLeft,z),east=lon(mapLeft+mapWidth,z);
                double north=lat(mapTop,z),south=lat(mapTop+mapHeight,z);
                String bbox=String.format(Locale.US,"%.6f,%.6f,%.6f,%.6f",west,south,east,north);
                // Map tiles are Web Mercator; request radar in the same projection so it
                // lines up (a lat/long image drifts more the farther out you zoom).
                double world=256.0*(1<<z),half=20037508.342789244;
                String mercator=String.format(Locale.US,"%.2f,%.2f,%.2f,%.2f",
                    mapLeft/world*2*half-half,half-(mapTop+mapHeight)/world*2*half,
                    (mapLeft+mapWidth)/world*2*half-half,half-mapTop/world*2*half);
                String url;
                if(national){
                    url="https://mapservices.weather.noaa.gov/eventdriven/rest/services/radar/radar_base_reflectivity/MapServer/export"
                       +"?bbox="+mercator+"&bboxSR=3857&imageSR=3857&size="+mapWidth+","+mapHeight
                       +"&format=png32&transparent=true&layers=show%3A3&f=image";
                }else{
                    String id=s.id.toLowerCase(Locale.US);
                    url="https://opengeo.ncep.noaa.gov/geoserver/"+id+"/ows?service=WMS"
                       +"&version=1.1.1&request=GetMap&layers="+id+"_"+p.toLowerCase(Locale.US)
                       +"&styles=&srs=EPSG%3A3857&bbox="+mercator
                       +"&width="+mapWidth+"&height="+mapHeight
                       +"&format=image%2Fpng&transparent=true";
                }
                // Never paint radar until the map tile layer has been drawn.
                // In particular, opaque NOAA no-data pixels must not replace
                // the street map with a large cyan rectangle.
                Bitmap radar=download(url);
                boolean radarAvailable=radar!=null&&!suspiciousRadarOverlay(radar);
                if(radarAvailable){
                    // WeatherWise-style overlay: radar precipitation remains
                    // visible, but streets, place names and the underlying
                    // map should show through even during heavy rain.
                    Paint radarBrush=new Paint(Paint.ANTI_ALIAS_FLAG|Paint.FILTER_BITMAP_FLAG);
                    radarBrush.setAlpha(180);
                    canvas.drawBitmap(radar,null,new Rect(0,0,mapWidth,mapHeight),radarBrush);
                }else if(radar!=null){
                    Log.w(LOG,"Skipped invalid NOAA radar overlay (opaque cyan/blue no-data)");
                }
                // Layer order: basemap -> NOAA rain -> transparent road reference
                // -> transparent city/place reference -> NWS warnings -> GPS.
                drawReferenceTiles(canvas,grid,transportReference,mapLeft,mapTop,rev);
                drawReferenceTiles(canvas,grid,placeReference,mapLeft,mapTop,rev);
                int warningsVisible=drawWarnings?
                    WeatherWarningOverlay.draw(canvas,warnings,z,mapLeft,mapTop,mapWidth,mapHeight):-2;
                canvas.restore();

                if(gLat!=null){
                    float pinX=headingUp?anchorX:(float)(mx(gLon,z)-x0);
                    float pinY=headingUp?anchorY:(float)(my(gLat,z)-y0);
                    if(tilt!=null){
                        float[] projected={pinX,pinY};tilt.mapPoints(projected);
                        pinX=projected[0];pinY=projected[1];
                    }
                    Paint pin=new Paint(Paint.ANTI_ALIAS_FLAG);
                    pin.setColor(0x99ffffff);
                    canvas.drawCircle(pinX,pinY,18,pin);
                    pin.setColor(0xfffc652c);
                    canvas.drawCircle(pinX,pinY,13,pin);
                    pin.setColor(Color.WHITE);
                    pin.setStyle(Paint.Style.STROKE);
                    pin.setStrokeWidth(3);
                    canvas.drawCircle(pinX,pinY,13,pin);
                    if(headingUp){
                        pin.setStyle(Paint.Style.FILL);
                        pin.setColor(0xffff9f30);
                        android.graphics.Path pointer=new android.graphics.Path();
                        pointer.moveTo(pinX,pinY-36);
                        pointer.lineTo(pinX-12,pinY-9);
                        pointer.lineTo(pinX+12,pinY-9);
                        pointer.close();
                        canvas.drawPath(pointer,pin);
                    }else if(bearing!=null){
                        pin.setStyle(Paint.Style.FILL);
                        pin.setColor(0xff2389ff);
                        android.graphics.Path pointer=new android.graphics.Path();
                        pointer.moveTo(pinX,pinY-34);
                        pointer.lineTo(pinX-9,pinY-15);
                        pointer.lineTo(pinX+9,pinY-15);
                        pointer.close();
                        canvas.save();
                        canvas.rotate(bearing,pinX,pinY);
                        canvas.drawPath(pointer,pin);
                        canvas.restore();
                    }
                }else if(!national){
                    Paint pin=new Paint(Paint.ANTI_ALIAS_FLAG);
                    pin.setColor(Color.WHITE);pin.setStyle(Paint.Style.STROKE);
                    pin.setStrokeWidth(2.5f);
                    canvas.drawCircle(w/2f,h/2f,9,pin);
                }
                if(headingUp){
                    // Small upright compass; its north needle indicates orientation
                    // as the map rotates to keep the driving direction at the top.
                    float cx=45,cy=h-81;
                    Paint compass=new Paint(Paint.ANTI_ALIAS_FLAG);
                    compass.setColor(0xd4152739);
                    canvas.drawCircle(cx,cy,29,compass);
                    compass.setColor(Color.WHITE);
                    compass.setStyle(Paint.Style.STROKE);
                    compass.setStrokeWidth(2);
                    canvas.drawCircle(cx,cy,28,compass);
                    double r=Math.toRadians(degrees);
                    float nx=cx-(float)Math.sin(r)*19f;
                    float ny=cy-(float)Math.cos(r)*19f;
                    compass.setStyle(Paint.Style.FILL);
                    compass.setStrokeWidth(3f);
                    canvas.drawLine(cx,cy,nx,ny,compass);
                    compass.setTextAlign(Paint.Align.CENTER);
                    compass.setTextSize(11);
                    canvas.drawText("N",nx,ny-5,compass);
                }
                if(warningsVisible>0){
                    Paint banner=new Paint(Paint.ANTI_ALIAS_FLAG);
                    banner.setColor(0xd01a2435);
                    canvas.drawRoundRect(12,10,Math.min(w-12,360),42,8,8,banner);
                    banner.setColor(Color.WHITE);
                    banner.setTextSize(16);
                    canvas.drawText(warningsVisible+" NWS warning areas",22,32,banner);
                }
                if(tilesDrawn==0){
                    Paint missing=new Paint(Paint.ANTI_ALIAS_FLAG);
                    missing.setColor(0xed13283b);
                    canvas.drawRoundRect(12,h/2f-23,w-12,h/2f+35,8,8,missing);
                    missing.setColor(Color.WHITE);
                    missing.setTextSize(19);
                    canvas.drawText("Street map unavailable - check connection",24,h/2f+4,missing);
                    Log.w(LOG,"No basemap tiles loaded for "+style+" at zoom "+z);
                }
                if(!radarAvailable){
                    Paint unavailable=new Paint(Paint.ANTI_ALIAS_FLAG);
                    unavailable.setColor(0xd01a2435);
                    canvas.drawRoundRect(12,h-65,Math.min(w-12,410),h-36,5,5,unavailable);
                    unavailable.setColor(Color.WHITE);
                    unavailable.setTextSize(14);
                    canvas.drawText("Radar unavailable · Map and NWS warnings remain",20,h-46,unavailable);
                }
                brush.setColor(0xca09111b);
                canvas.drawRoundRect(8,h-30,Math.min(w-8,490),h-5,5,5,brush);
                brush.setColor(Color.WHITE);brush.setTextSize(12);
                canvas.drawText("Map © OpenStreetMap contributors / Esri · Weather NOAA/NWS",14,h-13,brush);
                synchronized(lock){
                    if(rev!=revision){out.recycle();return;}
                    finished=out;
                    lastDisplayedZoom=z;
                    shownScale=(float)Math.pow(2,zoom-z)*pinchScale;
                    lastDisplayedLat=centerLat;
                    lastDisplayedLon=centerLon;
                }
                display();
                // Refresh the zoomed-out underlay for this view (few tiles, mostly cached).
                final int wz=Math.max(3,z-2);
                if(wz<z&&widePending.compareAndSet(false,true)){
                    try{wideExecutor.execute(()->{
                        try{render(s,p,national,rev,w,h,wz,auto,manualLatitude,manualLongitude,false,style,perspective,true);}
                        finally{widePending.set(false);}
                    });}catch(java.util.concurrent.RejectedExecutionException ignored){widePending.set(false);}
                }
            }catch(Throwable e){
                Log.e(LOG,"Radar rendering failed",e);
                if(out!=null && out!=finished && !out.isRecycled())out.recycle();
            }
        }
        private final Object surfaceLock=new Object();
        /** Called from the animation, gesture and render threads; one at a time. */
        private void display(){
            synchronized(surfaceLock){displayLocked();}
        }
        private void displayLocked(){
            if(gl!=null)return; // vector map is drawing on this surface
            Bitmap bitmap;Surface sf;
            synchronized(lock){sf=surface;bitmap=finished;}
            if(sf==null||!sf.isValid())return;
            Canvas c=null;
            try{
                c=sf.lockCanvas(null);
                c.drawColor(Color.rgb(13,26,39));
                if(bitmap!=null){
                    float scale=shownScale;
                    if(Math.abs(scale-1f)<0.001f)
                        c.drawBitmap(bitmap,null,new Rect(0,0,c.getWidth(),c.getHeight()),new Paint(Paint.FILTER_BITMAP_FLAG));
                    else {
                        boolean following;int shownZoom;synchronized(lock){following=followGps;shownZoom=lastDisplayedZoom;}
                        float pivotX=c.getWidth()/2f,pivotY=following?c.getHeight()*.67f:c.getHeight()/2f;
                        Bitmap under=wide;int underZoom=wideZoom;
                        if(scale<1f&&under!=null&&!under.isRecycled()&&underZoom<shownZoom){
                            // Fill around the shrinking picture with the wider map.
                            float underScale=scale*(float)Math.pow(2,shownZoom-underZoom);
                            android.graphics.Matrix u=new android.graphics.Matrix();
                            u.setScale(c.getWidth()/(float)under.getWidth(),c.getHeight()/(float)under.getHeight());
                            u.postScale(underScale,underScale,pivotX,pivotY);
                            c.drawBitmap(under,u,new Paint(Paint.FILTER_BITMAP_FLAG));
                        }
                        android.graphics.Matrix m=new android.graphics.Matrix();
                        m.setScale(c.getWidth()/(float)bitmap.getWidth(),c.getHeight()/(float)bitmap.getHeight());
                        m.postScale(scale,scale,pivotX,pivotY);
                        c.drawBitmap(bitmap,m,new Paint(Paint.FILTER_BITMAP_FLAG));
                    }
                }
                else {Paint p=new Paint(Paint.ANTI_ALIAS_FLAG);p.setColor(Color.WHITE);p.setTextSize(30);c.drawText("Loading NOAA radar…",30,75,p);}
            }catch(Exception e){Log.w(LOG,"Car surface not ready",e);}
            finally{if(c!=null){try{sf.unlockCanvasAndPost(c);}catch(Exception ignored){}}}
        }
    }
}
