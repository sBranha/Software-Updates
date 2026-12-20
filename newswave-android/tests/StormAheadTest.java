package com.newswave.live;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/** JVM checks for Storm Ahead geometry: distance, left/right and storm position. */
public final class StormAheadTest {
    private static void check(boolean ok,String what){if(!ok)throw new AssertionError(what);System.out.println("ok - "+what);}
    // Driver heading due north (0°) at this point in north Alabama.
    static final double LAT=34.50,LON=-86.30;
    private static StormAhead.Warning box(String event,double northMiles,double eastMilesFrom,double eastMilesTo,double lengthMiles){
        double[] south=StormAhead.project(LAT,LON,northMiles*StormAhead.METERS_PER_MILE,0);
        double[] north=StormAhead.project(LAT,LON,(northMiles+lengthMiles)*StormAhead.METERS_PER_MILE,0);
        double milesLon=StormAhead.METERS_PER_MILE/(111320*Math.cos(Math.toRadians(LAT)));
        double w=LON+eastMilesFrom*milesLon,e=LON+eastMilesTo*milesLon;
        StormAhead.Warning warning=new StormAhead.Warning(event+"|test",event);
        warning.rings.add(new double[][]{{w,south[0]},{e,south[0]},{e,north[0]},{w,north[0]},{w,south[0]}});
        return warning;
    }
    public static void main(String[] args){
        long now=System.currentTimeMillis();
        StormAhead.Hit left=StormAhead.assess(Collections.singletonList(box("Tornado Warning",2,-1.6,-0.4,1)),LAT,LON,0,now);
        check(left!=null&&"left".equals(left.side),"Warning west of a northbound driver is on the left");
        check(Math.abs(left.miles-2)<=0.26,"Left warning reported about 2 miles ahead: "+StormAhead.describeForLog(left));
        check(left.spoken().contains("about 2 miles")&&left.spoken().contains("on your left"),"Spoken: "+left.spoken());

        StormAhead.Hit right=StormAhead.assess(Collections.singletonList(box("Tornado Warning",3,0.4,1.8,1)),LAT,LON,0,now);
        check(right!=null&&"right".equals(right.side),"Warning east of a northbound driver is on the right");

        StormAhead.Hit ahead=StormAhead.assess(Collections.singletonList(box("Severe Thunderstorm Warning",1,-0.3,0.3,1)),LAT,LON,0,now);
        check(ahead!=null&&"ahead".equals(ahead.side)&&Math.abs(ahead.miles-1)<=0.26,"Warning across the road is ahead about 1 mile");

        StormAhead.Hit behind=StormAhead.assess(Collections.singletonList(box("Tornado Warning",-5,-1,1,2)),LAT,LON,0,now);
        check(behind==null,"Warning behind the driver is not reported as ahead");

        StormAhead.Hit far=StormAhead.assess(Collections.singletonList(box("Tornado Warning",12,-1,1,2)),LAT,LON,0,now);
        check(far==null,"Warning beyond ten miles is not reported");

        StormAhead.Hit inside=StormAhead.assess(Collections.singletonList(box("Tornado Warning",-1,-1,1,3)),LAT,LON,0,now);
        check(inside==null,"Warning covering the driver is left to the at-location alert");

        List<StormAhead.Warning> both=Arrays.asList(box("Severe Thunderstorm Warning",1,-0.4,0.4,1),box("Tornado Warning",4,0.3,1.5,1));
        StormAhead.Hit urgent=StormAhead.assess(both,LAT,LON,0,now);
        check(urgent!=null&&"Tornado Warning".equals(urgent.warning.event),"Tornado outranks a nearer thunderstorm warning");

        // Storm position: NWS says storm 2 miles north-northwest, moving from the SW (225°) at 0 kt.
        double[] storm=StormAhead.project(LAT,LON,2*StormAhead.METERS_PER_MILE,330);
        StormAhead.Warning tornado=box("Tornado Warning",1.5,-3,-0.6,2);
        String iso=java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC).withNano(0).toString();
        check(StormAhead.parseMotion(tornado,iso+"...storm...225DEG...0KT..."+
            String.format(java.util.Locale.US,"%.4f,%.4f",storm[0],storm[1])),"Parses NWS eventMotionDescription");
        StormAhead.Hit pos=StormAhead.assess(Collections.singletonList(tornado),LAT,LON,0,now);
        check(pos!=null&&pos.stormPosition&&"left".equals(pos.side)&&Math.abs(pos.miles-2)<0.2,
            "Storm position 2 miles to the front-left: "+StormAhead.describeForLog(pos));
        check(pos.spoken().contains("about 2 miles")&&pos.spoken().contains("on your left"),"Spoken: "+pos.spoken());

        StormAhead.Warning moving=new StormAhead.Warning("Tornado Warning|m","Tornado Warning");
        String earlier=java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC).minusMinutes(10).withNano(0).toString();
        check(StormAhead.parseMotion(moving,earlier+"...storm...270DEG...26KT..."+String.format(java.util.Locale.US,"%.4f,%.4f",LAT+0.05,LON-0.10)),"Parses moving storm");
        check(Math.abs(moving.motionTowardDeg-90)<0.01,"Motion FROM 270° means moving TOWARD 90°");
        StormAhead.Hit moved=StormAhead.stormHit(moving,LAT,LON,0,now);
        check(moved!=null&&"ahead".equals(moved.side),"Storm moved east by 10 minutes of motion is now ahead: "+StormAhead.describeForLog(moved));

        StormAhead.Warning stale=new StormAhead.Warning("Tornado Warning|s","Tornado Warning");
        String old=java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC).minusMinutes(45).withNano(0).toString();
        StormAhead.parseMotion(stale,old+"...storm...225DEG...20KT..."+String.format(java.util.Locale.US,"%.2f,%.2f",storm[0],storm[1]));
        check(StormAhead.stormHit(stale,LAT,LON,0,now)==null,"Storm position older than 30 minutes is not extrapolated");
        check(!StormAhead.parseMotion(new StormAhead.Warning("x","Tornado Warning"),"garbage"),"Malformed motion is ignored");

        check(!left.bucket().equals(StormAhead.assess(Collections.singletonList(box("Tornado Warning",0.6,-1.6,-0.4,1)),LAT,LON,0,now).bucket()),
            "Closing from 2 miles to under 1 mile triggers a new announcement");
        check(Math.abs(StormAhead.relative(350,10)-20)<1e-9&&Math.abs(StormAhead.relative(10,350)+20)<1e-9,"Relative angle wraps through north");
        System.out.println("StormAhead tests passed");
    }
}
