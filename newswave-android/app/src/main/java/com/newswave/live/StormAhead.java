package com.newswave.live;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure geometry for Drive Alerts (no Android types, so it is unit-tested on the JVM).
 *
 * Two kinds of evidence, both from official NWS warnings:
 *  1. The warning polygon: how far along the driver's straight-line heading the
 *     warned area begins, and whether it lies ahead, to the left or to the right.
 *  2. The NWS storm position (eventMotionDescription: time, motion, location),
 *     extrapolated by its stated motion for at most 30 minutes. This is the
 *     closest thing NWS publishes to "where the storm is".
 *
 * Neither is a road route or a guarantee; the wording says so. No result never
 * means "safe".
 */
final class StormAhead {
    static final double METERS_PER_MILE=1609.344;
    static final double LOOK_AHEAD_MILES=10.0,STEP_MILES=0.25;
    static final double[] LATERAL_MILES={0.5,1.0,2.0};
    static final double STORM_RANGE_MILES=10.0;
    static final long MAX_EXTRAPOLATE_MS=30L*60*1000;
    private static final double EARTH=6371000.0;

    static final class Warning {
        final String key,event;
        final List<double[][]> rings=new ArrayList<>(); // each ring: {lon,lat} pairs
        boolean hasStorm;
        double stormLat,stormLon,motionTowardDeg,speedMps;
        long stormTime;
        Warning(String key,String event){this.key=key;this.event=event;}
    }

    static final class Hit {
        final Warning warning;
        final boolean stormPosition;
        final double miles;
        final String side; // "ahead", "left", "right" or "both"
        Hit(Warning warning,boolean stormPosition,double miles,String side){
            this.warning=warning;this.stormPosition=stormPosition;this.miles=miles;this.side=side;
        }
        /** Coarse buckets so an approaching warning is re-announced, but not every poll. */
        String bucket(){
            String band=miles<1?"under1":miles<2?"1":miles<3?"2":miles<5?"3to5":"5plus";
            return (stormPosition?"STORM":"AREA")+"|"+side+"|"+band;
        }
        String milesText(){
            if(miles<0.5)return "less than half a mile";
            if(miles<1)return "about half a mile";
            long rounded=Math.round(miles);
            return "about "+rounded+(rounded==1?" mile":" miles");
        }
        String sideText(){
            switch(side){
                case "left":return "on your left";
                case "right":return "on your right";
                case "both":return "on both sides of the road ahead";
                default:return "straight ahead";
            }
        }
        String title(){
            return warning.event+(stormPosition?" storm ":" area ")+
                ("ahead".equals(side)?"ahead":sideText())+" · "+milesText();
        }
        String spoken(){
            if(stormPosition)
                return "Use extreme caution. "+warning.event+". The storm the Weather Service is tracking is "+
                    milesText()+" away, "+("ahead".equals(side)?"ahead of you":sideText())+
                    ". Position is estimated from the warning and may differ.";
            return "Use extreme caution. "+warning.event+" area "+
                ("ahead".equals(side)?"straight ahead":sideText())+", "+milesText()+
                " along your direction of travel. This is the warned area, not the exact storm.";
        }
        String description(){
            if(stormPosition)
                return "Official NWS "+warning.event+": the NWS-reported storm position, moved forward by its "+
                    "reported motion, is "+milesText()+" from you, "+sideText()+" relative to your current "+
                    "heading. Estimated, not a road route or exact location. Follow official guidance.";
            return "Official NWS "+warning.event+" area begins "+milesText()+" along your straight-line heading, "+
                sideText()+". Not a road route or storm-track prediction. Follow official guidance.";
        }
    }

    /** Lower is more urgent. */
    static int urgency(String event){
        if("Tornado Warning".equalsIgnoreCase(event))return 0;
        if("Flash Flood Warning".equalsIgnoreCase(event))return 1;
        if("Severe Thunderstorm Warning".equalsIgnoreCase(event))return 2;
        return 3;
    }

    /** NWS format: 2026-04-28T00:36:00-00:00...storm...239DEG...36KT...35.29,-97.46[ 35.30,-97.40] */
    private static final Pattern DEG=Pattern.compile("(\\d{1,3})DEG"),KT=Pattern.compile("(\\d{1,3})KT"),
        POINT=Pattern.compile("(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?)");
    static boolean parseMotion(Warning w,String text){
        if(text==null)return false;
        try{
            String[] parts=text.trim().split("\\.\\.\\.");
            if(parts.length<5)return false;
            long time=OffsetDateTime.parse(parts[0].trim()).toInstant().toEpochMilli();
            Matcher d=DEG.matcher(text),k=KT.matcher(text);
            if(!d.find()||!k.find())return false;
            double from=Double.parseDouble(d.group(1)),knots=Double.parseDouble(k.group(1));
            Matcher p=POINT.matcher(parts[parts.length-1]);
            double lat=0,lon=0;int count=0;
            while(p.find()){lat+=Double.parseDouble(p.group(1));lon+=Double.parseDouble(p.group(2));count++;}
            if(count==0)return false;
            lat/=count;lon/=count;
            if(Math.abs(lat)>90||Math.abs(lon)>180)return false;
            w.stormTime=time;w.stormLat=lat;w.stormLon=lon;
            w.motionTowardDeg=(from+180)%360; // NWS gives the direction the storm moves FROM
            w.speedMps=knots*0.514444;w.hasStorm=true;
            return true;
        }catch(Exception malformed){return false;}
    }

    static double[] project(double lat,double lon,double meters,double bearingDeg){
        double a=Math.toRadians(lat),o=Math.toRadians(lon),b=Math.toRadians(bearingDeg),d=meters/EARTH;
        double la=Math.asin(Math.sin(a)*Math.cos(d)+Math.cos(a)*Math.sin(d)*Math.cos(b));
        double lo=o+Math.atan2(Math.sin(b)*Math.sin(d)*Math.cos(a),Math.cos(d)-Math.sin(a)*Math.sin(la));
        return new double[]{Math.toDegrees(la),((Math.toDegrees(lo)+540)%360)-180};
    }
    static double distanceMeters(double lat1,double lon1,double lat2,double lon2){
        double p1=Math.toRadians(lat1),p2=Math.toRadians(lat2),dp=p2-p1,dl=Math.toRadians(lon2-lon1);
        double h=Math.sin(dp/2)*Math.sin(dp/2)+Math.cos(p1)*Math.cos(p2)*Math.sin(dl/2)*Math.sin(dl/2);
        return 2*EARTH*Math.asin(Math.min(1,Math.sqrt(h)));
    }
    static double bearing(double lat1,double lon1,double lat2,double lon2){
        double p1=Math.toRadians(lat1),p2=Math.toRadians(lat2),dl=Math.toRadians(lon2-lon1);
        double y=Math.sin(dl)*Math.cos(p2),x=Math.cos(p1)*Math.sin(p2)-Math.sin(p1)*Math.cos(p2)*Math.cos(dl);
        return (Math.toDegrees(Math.atan2(y,x))+360)%360;
    }
    /** Signed angle from heading to target, -180..180; negative is left. */
    static double relative(double heading,double target){
        double r=((target-heading)%360+540)%360-180;
        return r==-180?180:r;
    }
    static boolean contains(Warning w,double lat,double lon){
        for(double[][] ring:w.rings){
            boolean inside=false;
            for(int i=0,j=ring.length-1;i<ring.length;j=i++){
                double xi=ring[i][0],yi=ring[i][1],xj=ring[j][0],yj=ring[j][1];
                if((yi>lat)!=(yj>lat)&&lon<(xj-xi)*(lat-yi)/(yj-yi)+xi)inside=!inside;
            }
            if(inside)return true;
        }
        return false;
    }

    /** Storm position for this warning, or null when absent, stale, out of range or behind the driver. */
    static Hit stormHit(Warning w,double lat,double lon,double heading,long now){
        if(!w.hasStorm)return null;
        long age=now-w.stormTime;
        if(age<-5*60_000L||age>MAX_EXTRAPOLATE_MS)return null;
        double[] at=project(w.stormLat,w.stormLon,w.speedMps*Math.max(0,age)/1000.0,w.motionTowardDeg);
        double miles=distanceMeters(lat,lon,at[0],at[1])/METERS_PER_MILE;
        if(miles>STORM_RANGE_MILES)return null;
        double rel=relative(heading,bearing(lat,lon,at[0],at[1]));
        if(Math.abs(rel)>100&&miles>1.0)return null; // well behind the driver
        String side=Math.abs(rel)<=15?"ahead":rel<0?"left":"right";
        return new Hit(w,true,miles,side);
    }
    /** First point along the straight-line heading where the warned polygon is met. */
    static Hit areaHit(Warning w,double lat,double lon,double heading){
        if(w.rings.isEmpty())return null;
        for(double miles=STEP_MILES;miles<=LOOK_AHEAD_MILES+1e-9;miles+=STEP_MILES){
            double[] p=project(lat,lon,miles*METERS_PER_MILE,heading);
            if(contains(w,p[0],p[1]))return new Hit(w,false,miles,"ahead");
            boolean left=false,right=false;
            for(double lateral:LATERAL_MILES){
                double[] l=project(p[0],p[1],lateral*METERS_PER_MILE,heading-90);
                double[] r=project(p[0],p[1],lateral*METERS_PER_MILE,heading+90);
                left|=contains(w,l[0],l[1]);right|=contains(w,r[0],r[1]);
            }
            if(left||right)return new Hit(w,false,miles,left&&right?"both":left?"left":"right");
        }
        return null;
    }

    /**
     * Most urgent, then nearest, warning ahead of a moving driver. Warnings that
     * already cover the driver's position are handled by the at-location check.
     */
    static Hit assess(List<Warning> warnings,double lat,double lon,double heading,long now){
        Hit best=null;
        for(Warning w:warnings){
            if(contains(w,lat,lon))continue;
            Hit storm=stormHit(w,lat,lon,heading,now),area=areaHit(w,lat,lon,heading);
            Hit hit=storm!=null?storm:area;
            if(hit==null)continue;
            if(best==null||urgency(hit.warning.event)<urgency(best.warning.event)||
               (urgency(hit.warning.event)==urgency(best.warning.event)&&hit.miles<best.miles))best=hit;
        }
        return best;
    }

    static String describeForLog(Hit hit){
        return hit==null?"none":String.format(Locale.US,"%s %s %.2f mi %s",hit.warning.event,
            hit.stormPosition?"storm":"area",hit.miles,hit.side);
    }
}
