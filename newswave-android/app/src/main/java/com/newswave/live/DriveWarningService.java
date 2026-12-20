package com.newswave.live;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Explicitly opt-in, user-started foreground location monitoring.
 * Checks active NWS tornado, severe thunderstorm and flash flood warnings at the present location and at
 * points projected along the device's current course. It does not know
 * the navigation route and MUST NOT imply that no warning means safety.
 * No driving-map blocking dialogs. Optional phone speech requests audio focus.
 */
public final class DriveWarningService extends Service implements LocationListener {
    public static final String ACTION_STOP="com.newswire.live.STOP_DRIVE_MONITOR";
    public static final String PREF="newswire-drive-alerts";
    private static final String TAG="NewsWireDrive";
    private static final String MONITOR_CHANNEL="newswire_drive_monitor";
    private static final String WARNING_CHANNEL="newswire_tornado_warning";
    private static final int ONGOING_ID=840;
    private static final int WARNING_ID=841;
    private static final long POLL_MS=90L*1000; // More timely NWS checks while explicitly driving
    private static final long REPEAT_MS=20L*60*1000;
    private final ExecutorService network=Executors.newSingleThreadExecutor();
    private final Handler main=new Handler(Looper.getMainLooper());
    private static volatile boolean running=false;
    public static boolean isRunning(){return running;}
    private volatile Location latestFix;
    private final Runnable pollTick=new Runnable(){
        @Override public void run(){
            if(!active)return;
            checkLatestFix();
            main.postDelayed(this,POLL_MS);
        }
    };
    private LocationManager locationManager;
    private volatile boolean active=false,requesting=false;
    private long lastPoll=0,lastNotice=0;
    private String lastNoticeKey="";
    private NotificationManager notifications;
    private DrivingAlertSpeaker voice;
    @Override public void onCreate(){
        super.onCreate();
        notifications=(NotificationManager)getSystemService(Context.NOTIFICATION_SERVICE);
        voice=new DrivingAlertSpeaker(this);
        notifications.createNotificationChannel(new NotificationChannel(MONITOR_CHANNEL,
            "NewsWire driving weather monitoring",NotificationManager.IMPORTANCE_LOW));
        NotificationChannel danger=new NotificationChannel(WARNING_CHANNEL,
            "Severe weather warnings while driving",NotificationManager.IMPORTANCE_HIGH);
        danger.enableVibration(true);
        danger.setDescription("Official NWS severe weather warnings for your location or heading");
        notifications.createNotificationChannel(danger);
    }
    private PendingIntent launch(){
        Intent go=new Intent(this,MainActivity.class);
        go.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP);
        return PendingIntent.getActivity(this,845,go,
            PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
    }
    private Notification monitoringNotice(String detail){
        Intent stop=new Intent(this,DriveWarningService.class).setAction(ACTION_STOP);
        PendingIntent end=PendingIntent.getService(this,846,stop,
            PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this,MONITOR_CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("NewsWire · Drive Alerts on")
            .setContentText(detail)
            .setContentIntent(launch())
            .addAction(0,"Stop alerts",end)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setOngoing(true).setOnlyAlertOnce(true).build();
    }
    private void setMonitoringStatus(String status){
        notifications.notify(ONGOING_ID,monitoringNotice(status));
    }
    @Override public int onStartCommand(Intent intent,int flags,int startId){
        if(intent!=null&&ACTION_STOP.equals(intent.getAction())){
            getSharedPreferences(PREF,MODE_PRIVATE).edit().putBoolean("enabled",false).apply();
            end();
            return START_NOT_STICKY;
        }
        if(getSharedPreferences(PREF,MODE_PRIVATE).getBoolean("enabled",false)==false){
            end();return START_NOT_STICKY;
        }
        if(Build.VERSION.SDK_INT>=23
            &&checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED){
            getSharedPreferences(PREF,MODE_PRIVATE).edit().putBoolean("enabled",false).apply();
            end();return START_NOT_STICKY;
        }
        if(active)return START_STICKY;
        try{
            if(Build.VERSION.SDK_INT>=29)
                startForeground(ONGOING_ID,monitoringNotice("Waiting for a fresh GPS fix · no NWS check yet"),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            else startForeground(ONGOING_ID,monitoringNotice("Waiting for a fresh GPS fix · no NWS check yet"));
            active=true;running=true;
            main.removeCallbacks(pollTick);main.post(pollTick);
            locationManager=(LocationManager)getSystemService(Context.LOCATION_SERVICE);
            for(String provider:locationManager.getProviders(true)){
                try{locationManager.requestLocationUpdates(provider,5000,0f,this,Looper.getMainLooper());}
                catch(Exception e){Log.w(TAG,"Location provider unavailable",e);}
            }
            Location best=null;
            for(String provider:locationManager.getProviders(true)){
                try{
                    Location loc=locationManager.getLastKnownLocation(provider);
                    if(loc!=null&&(best==null||loc.getTime()>best.getTime()))best=loc;
                }catch(Exception ignored){}
            }
            if(best!=null&&System.currentTimeMillis()-best.getTime()<90000)onLocationChanged(best);
        }catch(Exception e){
            Log.e(TAG,"Could not start Drive Alerts",e);
            getSharedPreferences(PREF,MODE_PRIVATE).edit().putBoolean("enabled",false).apply();
            end();return START_NOT_STICKY;
        }
        return START_STICKY; // Restore only this previously opted-in foreground session.
    }
    private void end(){
        active=false;running=false;main.removeCallbacksAndMessages(null);
        if(locationManager!=null)try{locationManager.removeUpdates(this);}catch(Exception ignored){}
        if(voice!=null){voice.shutdown();voice=null;}
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }
    @Override public void onLocationChanged(Location location){
        if(!active||location==null||!location.hasAccuracy()||location.getAccuracy()>150f
            ||System.currentTimeMillis()-location.getTime()>DrivePollPolicy.MAX_FIX_AGE_MS)return;
        latestFix=new Location(location);
        checkLatestFix();
    }
    private String lastCheck(){
        long checked=getSharedPreferences(PREF,MODE_PRIVATE).getLong("last_success",0);
        return checked==0?"no successful check yet":"last success "+
            new java.text.SimpleDateFormat("h:mm:ss a",Locale.US).format(new java.util.Date(checked));
    }
    private void checkLatestFix(){
        if(!active)return;
        Location current=latestFix;
        long age=current==null?Long.MAX_VALUE:System.currentTimeMillis()-current.getTime();
        if(current==null||age<0||age>DrivePollPolicy.MAX_FIX_AGE_MS){
            setMonitoringStatus("Waiting for fresh GPS · "+lastCheck());return;
        }
        long now=android.os.SystemClock.elapsedRealtime();
        if(!DrivePollPolicy.due(active,requesting,now,lastPoll,age,current.getAccuracy()))return;
        lastPoll=now;requesting=true;
        final Location fix=new Location(current);
        network.execute(()->{
            RefreshBudget.begin(55_000L);
            try{
                inspect(fix);
                if(active){
                    getSharedPreferences(PREF,MODE_PRIVATE).edit()
                        .putLong("last_success",System.currentTimeMillis()).apply();
                    main.post(()->{if(active)setMonitoringStatus("NWS checked · "+lastCheck()+" · alerts can change");});
                }
            }catch(Exception error){
                Log.w(TAG,"NWS driving alert check unavailable",error);
                if(active)main.post(()->{if(active)setMonitoringStatus("NWS check unavailable · "+lastCheck());});
            }finally{RefreshBudget.clear();requesting=false;}
        });
    }
    private static Location projected(Location origin,double meters){
        return projected(origin,meters,origin.getBearing());
    }
    private static Location projected(Location origin,double meters,float heading){
        // Spherical great-circle projection from GPS course, NOT a road route.
        double radius=6371000.0, bearing=Math.toRadians(heading);
        double a=Math.toRadians(origin.getLatitude()),o=Math.toRadians(origin.getLongitude());
        double d=meters/radius;
        double destLat=Math.asin(Math.sin(a)*Math.cos(d)+Math.cos(a)*Math.sin(d)*Math.cos(bearing));
        double destLon=o+Math.atan2(Math.sin(bearing)*Math.sin(d)*Math.cos(a),
            Math.cos(d)-Math.sin(a)*Math.sin(destLat));
        Location point=new Location("heading-projection");
        point.setLatitude(Math.toDegrees(destLat));
        point.setLongitude(Math.toDegrees(destLon));
        return point;
    }
    private static Location sideSample(Location origin,double aheadMeters,double offsetMeters,boolean left){
        Location ahead=projected(origin,aheadMeters);
        float sideAngle=origin.getBearing()+(left?-90f:90f);
        return projected(ahead,offsetMeters,sideAngle);
    }
    private Set<String> severeWarnings(Location location) throws Exception{
        String coord=String.format(Locale.US,"%.5f,%.5f",
            location.getLatitude(),location.getLongitude());
        HttpURLConnection connection=null;
        try{
            connection=(HttpURLConnection)new URL("https://api.weather.gov/alerts/active?point="+coord)
                .openConnection();
            connection.setConnectTimeout(RefreshBudget.timeout(6500)/2+1);connection.setReadTimeout(RefreshBudget.timeout(9000)/2+1);
            connection.setRequestProperty("Accept","application/geo+json");
            connection.setRequestProperty("User-Agent",
                "NewsWire Drive Alerts/0.7.18 (https://github.com/sBranha/Software-Updates)");
            if(connection.getResponseCode()!=200)
                throw new IllegalStateException("NWS HTTP "+connection.getResponseCode());
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            try(InputStream input=connection.getInputStream()){
                byte[] block=new byte[8192];int n;
                while(true){
                    connection.setReadTimeout(RefreshBudget.timeout(9000));
                    n=input.read(block);if(n==-1)break;
                    if(bytes.size()+n>512*1024)throw new IllegalStateException("NWS alert response too large");
                    bytes.write(block,0,n);
                }
            }
            JSONObject data=new JSONObject(bytes.toString("UTF-8"));
            JSONArray features=data.optJSONArray("features");
            if(features==null)throw new IllegalStateException("NWS features missing");
            Set<String> result=new HashSet<>();
            for(int i=0;i<features.length();i++){
                JSONObject item=features.optJSONObject(i);
                if(item==null)continue;
                JSONObject props=item.optJSONObject("properties");
                if(props==null)continue;
                String event=props.optString("event","");
                if(!"Tornado Warning".equalsIgnoreCase(event)
                    &&!"Severe Thunderstorm Warning".equalsIgnoreCase(event)
                    &&!"Flash Flood Warning".equalsIgnoreCase(event))continue;
                if("Cancel".equalsIgnoreCase(props.optString("messageType","")))continue;
                if(!"Actual".equalsIgnoreCase(props.optString("status","Actual")))continue;
                String id=item.optString("id",props.optString("id",""));
                if(!id.isEmpty())result.add(event+"|"+id);
            }
            return result;
        }finally{if(connection!=null)connection.disconnect();}
    }
    private static final String[] SEVERE_EVENTS={"Tornado%20Warning","Severe%20Thunderstorm%20Warning","Flash%20Flood%20Warning"};
    /**
     * Every active severe warning in the US with its polygon and NWS storm position.
     * One request per event type (single-value filter). If any request fails the
     * whole result is discarded so a partial list is never treated as complete.
     */
    private java.util.List<StormAhead.Warning> severeWarningShapes() throws Exception{
        java.util.List<StormAhead.Warning> all=new java.util.ArrayList<>();
        for(String event:SEVERE_EVENTS){
            if(!active)throw new IllegalStateException("Drive Alerts stopped");
            all.addAll(severeWarningShapes(event));
        }
        return all;
    }
    private java.util.List<StormAhead.Warning> severeWarningShapes(String eventQuery) throws Exception{
        HttpURLConnection connection=null;
        try{
            connection=(HttpURLConnection)new URL("https://api.weather.gov/alerts/active?status=actual&event="+eventQuery)
                .openConnection();
            connection.setConnectTimeout(RefreshBudget.timeout(8000));connection.setReadTimeout(RefreshBudget.timeout(15000));
            connection.setRequestProperty("Accept","application/geo+json");
            connection.setRequestProperty("User-Agent",
                "NewsWire Drive Alerts/0.7.18 (https://github.com/sBranha/Software-Updates)");
            if(connection.getResponseCode()!=200)
                throw new IllegalStateException("NWS HTTP "+connection.getResponseCode());
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            try(InputStream input=connection.getInputStream()){
                byte[] block=new byte[16384];int n;
                while((n=input.read(block))!=-1){
                    // Large outbreak days can be several megabytes; still bound memory.
                    if(bytes.size()+n>8*1024*1024)throw new IllegalStateException("NWS warning list too large");
                    bytes.write(block,0,n);
                }
            }
            JSONArray features=new JSONObject(bytes.toString("UTF-8")).optJSONArray("features");
            if(features==null)throw new IllegalStateException("NWS features missing");
            java.util.List<StormAhead.Warning> result=new java.util.ArrayList<>();
            for(int i=0;i<features.length();i++){
                JSONObject item=features.optJSONObject(i);
                JSONObject props=item==null?null:item.optJSONObject("properties");
                if(props==null)continue;
                String event=props.optString("event","");
                if(StormAhead.urgency(event)>2)continue; // ignore anything the filter let through
                if("Cancel".equalsIgnoreCase(props.optString("messageType","")))continue;
                if(!"Actual".equalsIgnoreCase(props.optString("status","Actual")))continue;
                String id=item.optString("id",props.optString("id",""));
                if(id.isEmpty())continue;
                StormAhead.Warning warning=new StormAhead.Warning(event+"|"+id,event);
                JSONObject geometry=item.optJSONObject("geometry");
                if(geometry!=null){
                    JSONArray coordinates=geometry.optJSONArray("coordinates");
                    if("Polygon".equals(geometry.optString("type")))addPolygon(warning,coordinates);
                    else if("MultiPolygon".equals(geometry.optString("type"))&&coordinates!=null)
                        for(int p=0;p<coordinates.length();p++)addPolygon(warning,coordinates.optJSONArray(p));
                }
                JSONObject parameters=props.optJSONObject("parameters");
                JSONArray motion=parameters==null?null:parameters.optJSONArray("eventMotionDescription");
                if(motion!=null&&motion.length()>0)StormAhead.parseMotion(warning,motion.optString(0,null));
                if(!warning.rings.isEmpty()||warning.hasStorm)result.add(warning);
            }
            return result;
        }finally{if(connection!=null)connection.disconnect();}
    }
    private static void addPolygon(StormAhead.Warning warning,JSONArray polygon){
        if(polygon==null||polygon.length()==0)return;
        JSONArray outer=polygon.optJSONArray(0); // outer ring; warning polygons have no holes
        if(outer==null||outer.length()<3)return;
        double[][] ring=new double[outer.length()][];
        for(int i=0;i<outer.length();i++){
            JSONArray point=outer.optJSONArray(i);
            if(point==null||point.length()<2)return;
            ring[i]=new double[]{point.optDouble(0),point.optDouble(1)};
        }
        warning.rings.add(ring);
    }
    private static String mostUrgent(Set<String> alerts){
        for(String kind:new String[]{"Tornado Warning","Flash Flood Warning",
                                     "Severe Thunderstorm Warning"}){
            for(String key:alerts)if(key.startsWith(kind+"|"))return key;
        }
        return null;
    }
    private static String warningType(String key){
        int separator=key.indexOf('|');
        return separator<0?"NWS Warning":key.substring(0,separator);
    }
    private void inspect(Location fix) throws Exception{
        Set<String> current=severeWarnings(fix);
        if(!active)return;
        String atLocation=mostUrgent(current);
        if(atLocation!=null){
            String event=warningType(atLocation);
            emit("IN_WARNING",atLocation,
                event+" at your location",
                "Official NWS "+event+" covers your current position. "+
                ("Tornado Warning".equals(event)?"Seek sturdy shelter immediately.":
                "Flash Flood Warning".equals(event)?"Never drive through flooded roads.":
                "Monitor official guidance and seek shelter if threatened."),
                "Use extreme caution. "+event+" at your current location. "+
                ("Tornado Warning".equals(event)?"Seek sturdy shelter immediately.":
                "Flash Flood Warning".equals(event)?"Never drive into floodwater.":
                "Follow official warnings and find safe shelter if needed."));
            return;
        }
        // Straight-line heading is not a navigation route or storm-motion forecast.
        if(fix.hasBearing()&&fix.hasSpeed()&&fix.getSpeed()>=5f
            &&fix.getAccuracy()<=100f){
            // Preferred: one request for every active severe warning with its polygon
            // and NWS storm position, then fine-grained local geometry (every quarter
            // mile out to ten miles, up to two miles either side).
            java.util.List<StormAhead.Warning> regional=null;
            try{regional=severeWarningShapes();}
            catch(Exception unavailable){Log.w(TAG,"Regional NWS warning shapes unavailable; using point samples",unavailable);}
            if(!active)return;
            if(regional!=null){
                StormAhead.Hit hit=StormAhead.assess(regional,fix.getLatitude(),fix.getLongitude(),
                    fix.getBearing(),System.currentTimeMillis());
                if(hit!=null){
                    emit("AHEAD|"+hit.bucket(),hit.warning.key,hit.title(),hit.description(),hit.spoken());
                    return;
                }
                if(active)main.post(()->setMonitoringStatus(
                    "Monitoring NWS · nothing found ahead at last check; alerts can change"));
                return;
            }
            // Fallback when the regional request fails: coarse point samples.
            for(double meters:new double[]{1609,4828,9656}){
                Location point=projected(fix,meters);
                Set<String> future=severeWarnings(point);
                if(!active)return;
                future.removeAll(current);
                String ahead=mostUrgent(future);
                if(ahead!=null){
                    String event=warningType(ahead);
                    String miles=String.format(Locale.US,"%.0f",meters/1609.344);
                    emit("AHEAD",ahead,event+" area ahead on your heading",
                        "Your current direction of travel may enter an official NWS "+event+
                        " area in approximately "+miles+
                        " miles. This is not a route or storm-track prediction. Check official guidance.",
                        "Use extreme caution. "+event+" area ahead, approximately "+
                        miles+" miles in your direction of travel. "+
                        "This describes a warning area, not the tornado's exact location.");
                    return;
                }
            }
            // Only describe the warning *area* to the left or right of the
            // straight GPS course. Side samples cannot locate the tornado
            // itself or predict an actual road crossing.
            for(double meters:new double[]{4828,9656}){
                Set<String> left=severeWarnings(sideSample(fix,meters,1200,true));
                Set<String> right=severeWarnings(sideSample(fix,meters,1200,false));
                if(!active)return;
                left.removeAll(current);right.removeAll(current);
                String onLeft=mostUrgent(left),onRight=mostUrgent(right);
                String miles=String.format(Locale.US,"%.0f",meters/1609.344);
                if(onLeft==null && onRight==null)continue;
                if(onLeft!=null && onRight!=null){
                    // If both sides are within warning polygons, avoid giving
                    // a misleading left-versus-right claim.
                    String event=warningType(onLeft);
                    emit("BOTH_SIDES",onLeft,event+" areas near your heading",
                         "Official NWS "+event+" areas detected on both sides of your straight-ahead heading, "+
                         "approximately "+miles+" miles ahead. Not a road-route or storm-track prediction.",
                         "Use extreme caution. NWS "+event+
                         " areas are near both sides of your direction of travel, approximately "+
                         miles+" miles ahead. This is not the exact storm location.");
                    return;
                }
                boolean isLeft=onLeft!=null;
                String key=isLeft?onLeft:onRight,side=isLeft?"left":"right";
                String event=warningType(key);
                emit("SIDE_"+side.toUpperCase(Locale.US),key,
                     event+" area to your "+side+" ahead",
                     "Official NWS "+event+" area sampled to the "+side+" of your "+
                     "current straight-ahead heading, about "+miles+
                     " miles ahead. This is not a road route or tornado location.",
                     "Use extreme caution. "+event+" area to your "+side+
                     " of the direction you're traveling, approximately "+
                     miles+" miles ahead. The actual storm location may differ.");
                return;
            }
        }
        if(active)main.post(()->setMonitoringStatus(
            "Monitoring NWS · last check completed; alerts can change"));
    }
    private void emit(String kind,String alertId,String title,String description,String spoken){
        long now=System.currentTimeMillis();
        String key=kind+"|"+alertId;
        if(key.equals(lastNoticeKey)&&now-lastNotice<REPEAT_MS)return;
        lastNoticeKey=key;lastNotice=now;
        if(!active)return;
        main.post(()->{
            if(!active)return;
            Notification notice=new NotificationCompat.Builder(this,WARNING_CHANNEL)
                .setSmallIcon(R.drawable.ic_launcher)
                .setContentTitle(title)
                .setContentText(description)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(description))
                .setContentIntent(launch())
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true).build();
            notifications.notify(WARNING_ID,notice);
            if(voice!=null)voice.announce(spoken);
            setMonitoringStatus(title);
        });
    }
    @Nullable @Override public IBinder onBind(Intent intent){return null;}
    @Override public void onDestroy(){
        active=false;running=false;main.removeCallbacksAndMessages(null);
        if(locationManager!=null)try{locationManager.removeUpdates(this);}catch(Exception ignored){}
        network.shutdownNow();
        if(voice!=null){voice.shutdown();voice=null;}
        super.onDestroy();
    }
}
