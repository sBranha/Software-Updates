package com.nikonautoupload;

import android.hardware.usb.*;

import java.io.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * Generic USB Still-Image/PTP transport for Android USB Host mode.
 *
 * This class intentionally contains no Nikon-specific UI or Flickr logic.  It
 * talks standard PTP over USB bulk endpoints so other camera brands can use
 * the same module when they expose a compatible Still Image interface.
 */
public final class UsbPtpCamera implements Closeable {
    public interface ProgressListener {
        void onProgress(long done, long total);
    }

    public static final class PhotoObject {
        public final int handle;
        public final int storageId;
        public final int format;
        public final long size;
        public final String name;
        public final String captureDate;
        public final int width;
        public final int height;

        PhotoObject(int handle, int storageId, int format, long size, String name,
                    String captureDate, int width, int height) {
            this.handle=handle; this.storageId=storageId; this.format=format; this.size=size;
            this.name=name==null?"":name; this.captureDate=captureDate==null?"":captureDate;
            this.width=width; this.height=height;
        }

        /** Identifies the file across USB reconnects (object handles may be renumbered). */
        public String signature() {
            return "v2:"+Integer.toUnsignedString(storageId)+":"+name+":"+size+":"+captureDate;
        }

        /** Signature format used up to 0.8.7, still honoured so old imports aren't repeated. */
        public String legacySignature() {
            return Integer.toUnsignedString(storageId)+":"+Integer.toUnsignedString(handle)+":"+size+":"+name;
        }

        public boolean isJpeg() {
            String x=name.toLowerCase(Locale.US);
            return format==0x3801 || x.endsWith(".jpg") || x.endsWith(".jpeg");
        }

        public boolean isRaw() {
            String x=name.toLowerCase(Locale.US);
            return x.endsWith(".nef") || x.endsWith(".nrw") || x.endsWith(".dng") ||
                    x.endsWith(".arw") || x.endsWith(".cr2") || x.endsWith(".cr3") ||
                    x.endsWith(".raf") || x.endsWith(".rw2") || x.endsWith(".orf") ||
                    x.endsWith(".pef") || x.endsWith(".srw");
        }
    }

    private static final int CONTAINER_COMMAND=1;
    private static final int CONTAINER_DATA=2;
    private static final int CONTAINER_RESPONSE=3;
    private static final int RESPONSE_OK=0x2001;
    private static final int RESPONSE_SESSION_ALREADY_OPEN=0x201E;

    /** PTP class "Device Reset" request, then clear any halt on the bulk pipes. */
    private static void resetPtp(UsbDeviceConnection c,UsbInterface f,UsbEndpoint in,UsbEndpoint out){
        try{c.controlTransfer(0x21,0x66,0,f.getId(),null,0,3000);}catch(Exception ignored){}
        for(UsbEndpoint ep:new UsbEndpoint[]{in,out}){
            try{c.controlTransfer(0x02,0x01,0,ep.getAddress(),null,0,1000);}catch(Exception ignored){} // CLEAR_FEATURE(ENDPOINT_HALT)
        }
        try{Thread.sleep(300);}catch(InterruptedException ie){Thread.currentThread().interrupt();}
    }

    private static final int OP_OPEN_SESSION=0x1002;
    private static final int OP_CLOSE_SESSION=0x1003;
    private static final int OP_GET_STORAGE_IDS=0x1004;
    private static final int OP_GET_OBJECT_HANDLES=0x1007;
    private static final int OP_GET_OBJECT_INFO=0x1008;
    private static final int OP_GET_OBJECT=0x1009;
    private static final int OP_DELETE_OBJECT=0x100B;

    private final UsbManager manager;
    private UsbDevice device;
    private UsbDeviceConnection connection;
    private UsbInterface ptpInterface;
    private UsbEndpoint bulkIn, bulkOut, interruptIn;
    private int transactionId=1;
    private boolean sessionOpen;
    private final Map<Integer,PhotoObject> infoCache=new HashMap<>();

    public UsbPtpCamera(UsbManager manager) { this.manager=manager; }

    public static boolean isPtpDevice(UsbDevice d) {
        if(d==null)return false;
        if(d.getDeviceClass()==UsbConstants.USB_CLASS_STILL_IMAGE)return true;
        for(int i=0;i<d.getInterfaceCount();i++){
            UsbInterface f=d.getInterface(i);
            if(f.getInterfaceClass()==UsbConstants.USB_CLASS_STILL_IMAGE)return true;
        }
        return false;
    }

    public synchronized void open(UsbDevice d) throws IOException {
        close();
        if(d==null)throw new IOException("No USB camera supplied");
        if(!manager.hasPermission(d))throw new SecurityException("USB permission not granted");
        UsbInterface found=null;
        for(int i=0;i<d.getInterfaceCount();i++){
            UsbInterface f=d.getInterface(i);
            if(f.getInterfaceClass()==UsbConstants.USB_CLASS_STILL_IMAGE){found=f;break;}
        }
        if(found==null && d.getDeviceClass()==UsbConstants.USB_CLASS_STILL_IMAGE && d.getInterfaceCount()>0)found=d.getInterface(0);
        if(found==null)throw new IOException("Camera does not expose a USB PTP/Still Image interface");

        UsbEndpoint in=null,out=null,intr=null;
        for(int i=0;i<found.getEndpointCount();i++){
            UsbEndpoint ep=found.getEndpoint(i);
            if(ep.getType()==UsbConstants.USB_ENDPOINT_XFER_BULK){
                if(ep.getDirection()==UsbConstants.USB_DIR_IN)in=ep; else out=ep;
            }else if(ep.getType()==UsbConstants.USB_ENDPOINT_XFER_INT && ep.getDirection()==UsbConstants.USB_DIR_IN)intr=ep;
        }
        if(in==null||out==null)throw new IOException("Camera PTP bulk endpoints were not found");

        UsbDeviceConnection c=manager.openDevice(d);
        if(c==null)throw new IOException("Android could not open the USB camera");
        if(!c.claimInterface(found,true)){c.close();throw new IOException("Android could not claim the camera PTP interface");}

        device=d; connection=c; ptpInterface=found; bulkIn=in; bulkOut=out; interruptIn=intr;
        transactionId=1; infoCache.clear(); rxPos=0; rxLen=0;
        int response;
        try{response=executeNoDataWithTx(OP_OPEN_SESSION,0,1);}
        catch(IOException first){
            // A camera left mid-transfer (unplugged, or woken from "upload priority") can have a stalled
            // pipe or a stale session. Reset the PTP interface, clear both pipes, and try once more.
            resetPtp(c,found,in,out);
            rxPos=0; rxLen=0;
            try{response=executeNoDataWithTx(OP_OPEN_SESSION,0,1);}
            catch(IOException again){close();throw new IOException("Camera didn't answer when opening the USB session ("+again.getMessage()+")");}
        }
        if(response==RESPONSE_SESSION_ALREADY_OPEN)response=RESPONSE_OK;
        if(response!=RESPONSE_OK){close();throw new IOException("Camera rejected PTP OpenSession: 0x"+Integer.toHexString(response));}
        transactionId=1; // OpenSession uses transaction 0; operations start at 1
        sessionOpen=true;
    }

    public UsbDevice getDevice(){return device;}
    public boolean isOpen(){return connection!=null&&sessionOpen;}

    public synchronized List<PhotoObject> listPhotos() throws IOException {
        ensureOpen();
        int[] storages=parseU32Array(executeData(OP_GET_STORAGE_IDS));
        LinkedHashSet<Integer> handles=new LinkedHashSet<>();
        for(int storage:storages){
            byte[] data=executeData(OP_GET_OBJECT_HANDLES,storage,0,0);
            for(int h:parseU32Array(data))handles.add(h);
        }
        infoCache.keySet().retainAll(handles);
        ArrayList<PhotoObject> photos=new ArrayList<>();
        for(int handle:handles){
            PhotoObject obj=infoCache.get(handle);
            if(obj==null){
                try{obj=parseObjectInfo(handle,executeData(OP_GET_OBJECT_INFO,handle));infoCache.put(handle,obj);}
                catch(Exception ignored){continue;}
            }
            if(isPhotoName(obj.name)||obj.format==0x3801)photos.add(obj);
        }
        photos.sort((a,b)->Integer.compareUnsigned(b.handle,a.handle));
        return photos;
    }

    /** All object handles on every card (cheap; used to spot newly shot photos). */
    public synchronized LinkedHashSet<Integer> listHandles() throws IOException {
        ensureOpen();
        int[] storages=parseU32Array(executeData(OP_GET_STORAGE_IDS));
        LinkedHashSet<Integer> handles=new LinkedHashSet<>();
        for(int storage:storages){
            try{for(int h:parseU32Array(executeData(OP_GET_OBJECT_HANDLES,storage,0,0)))handles.add(h);}
            catch(IOException e){ if(storages.length==1)throw e; } // an empty / busy second slot must not hide the first
        }
        return handles;
    }

    /** ObjectInfo for one handle, or null when it is not a photo (folders, movies, sidecar files). */
    public synchronized PhotoObject photoInfo(int handle) throws IOException {
        ensureOpen();
        PhotoObject obj=infoCache.get(handle);
        if(obj==null){obj=parseObjectInfo(handle,executeData(OP_GET_OBJECT_INFO,handle));infoCache.put(handle,obj);}
        return (isPhotoName(obj.name)||obj.format==0x3801)?obj:null;
    }

    public static final int EVENT_OBJECT_ADDED=0x4002;
    public static final int EVENT_CAPTURE_COMPLETE=0x400D;

    /**
     * Waits up to timeoutMs for a camera event on the interrupt pipe.
     * Returns {eventCode, param1} or null when nothing arrived (or the camera has no event pipe).
     */
    public int[] readEvent(int timeoutMs) throws IOException {
        UsbDeviceConnection c=connection; UsbEndpoint ep=interruptIn;
        if(c==null)throw new IOException("USB camera disconnected");
        if(ep==null){try{Thread.sleep(timeoutMs);}catch(InterruptedException ie){Thread.currentThread().interrupt();}return null;}
        byte[] buf=new byte[Math.max(64,ep.getMaxPacketSize())];
        int n=c.bulkTransfer(ep,buf,buf.length,timeoutMs);
        if(n<12)return null;
        ByteBuffer b=ByteBuffer.wrap(buf,0,n).order(ByteOrder.LITTLE_ENDIAN);
        b.getInt(); int type=b.getShort()&0xffff; int code=b.getShort()&0xffff; b.getInt();
        if(type!=4)return null;
        int param=n>=16?b.getInt():0;
        return new int[]{code,param};
    }

    public synchronized void download(PhotoObject photo, File destination, ProgressListener progress) throws IOException {
        ensureOpen();
        if(photo==null)throw new IOException("No photo selected");
        File parent=destination.getParentFile();
        if(parent!=null&&!parent.exists()&&!parent.mkdirs())throw new IOException("Could not create import folder");
        int tx=nextTx();
        sendCommand(OP_GET_OBJECT,tx,photo.handle);
        Header first=readHeader(30000);
        if(first.type==CONTAINER_RESPONSE){
            drain(first.length-12,30000);throw new IOException("GetObject failed: 0x"+Integer.toHexString(first.code));
        }
        if(first.type!=CONTAINER_DATA||first.code!=OP_GET_OBJECT||first.tx!=tx)throw new IOException("Unexpected PTP data container while downloading");
        long total=Integer.toUnsignedLong(first.length)-12L;
        long done=0;
        byte[] buffer=new byte[256*1024];
        try(OutputStream out=new BufferedOutputStream(new FileOutputStream(destination))){
            long remaining=total;
            while(remaining>0){
                int want=(int)Math.min(buffer.length,remaining);
                int n=bulkRead(buffer,0,want,30000);
                if(n<=0)throw new EOFException("USB photo transfer stopped early");
                out.write(buffer,0,n); remaining-=n; done+=n;
                if(progress!=null)progress.onProgress(done,total);
            }
        }catch(Exception e){destination.delete();throw e;}
        Header response=readHeader(30000);
        if(response.length>12)drain(response.length-12,30000);
        if(response.type!=CONTAINER_RESPONSE||response.tx!=tx||response.code!=RESPONSE_OK){destination.delete();throw new IOException("Camera reported transfer failure: 0x"+Integer.toHexString(response.code));}
        if(progress!=null)progress.onProgress(total,total);
    }

    public synchronized void delete(PhotoObject photo) throws IOException {
        ensureOpen();
        int response=executeNoData(OP_DELETE_OBJECT,photo.handle,0);
        if(response!=RESPONSE_OK)throw new IOException("DeleteObject failed: 0x"+Integer.toHexString(response));
        infoCache.remove(photo.handle);
    }

    private byte[] executeData(int op,int... params) throws IOException {
        int tx=nextTx();
        sendCommand(op,tx,params);
        Header first=readHeader(15000);
        if(first.type==CONTAINER_RESPONSE){
            if(first.length>12)drain(first.length-12,15000);
            throw new IOException("PTP operation 0x"+Integer.toHexString(op)+" failed: 0x"+Integer.toHexString(first.code));
        }
        if(first.type!=CONTAINER_DATA||first.code!=op||first.tx!=tx)throw new IOException("Unexpected PTP data response for 0x"+Integer.toHexString(op));
        int payload=first.length-12;
        if(payload<0||payload>64*1024*1024)throw new IOException("PTP response is too large: "+payload);
        byte[] data=new byte[payload];
        readFully(data,0,payload,30000);
        Header response=readHeader(15000);
        if(response.length>12)drain(response.length-12,15000);
        if(response.type!=CONTAINER_RESPONSE||response.tx!=tx||response.code!=RESPONSE_OK)throw new IOException("PTP response 0x"+Integer.toHexString(response.code));
        return data;
    }

    private int executeNoData(int op,int... params) throws IOException {
        return executeNoDataWithTx(op,nextTx(),params);
    }

    private int executeNoDataWithTx(int op,int tx,int... params) throws IOException {
        sendCommand(op,tx,params);
        Header response=readHeader(15000);
        if(response.length>12)drain(response.length-12,15000);
        if(response.type!=CONTAINER_RESPONSE||response.tx!=tx)throw new IOException("Unexpected PTP command response");
        return response.code;
    }

    private int nextTx(){return transactionId++;}

    private void sendCommand(int op,int tx,int... params) throws IOException {
        int count=params==null?0:params.length;
        ByteBuffer b=ByteBuffer.allocate(12+count*4).order(ByteOrder.LITTLE_ENDIAN);
        b.putInt(b.capacity()).putShort((short)CONTAINER_COMMAND).putShort((short)op).putInt(tx);
        if(params!=null)for(int p:params)b.putInt(p);
        bulkWrite(b.array(),0,b.capacity(),15000);
    }

    private Header readHeader(int timeout) throws IOException {
        byte[] h=new byte[12]; readFully(h,0,12,timeout);
        ByteBuffer b=ByteBuffer.wrap(h).order(ByteOrder.LITTLE_ENDIAN);
        int len=b.getInt(); int type=b.getShort()&0xffff; int code=b.getShort()&0xffff; int tx=b.getInt();
        if(len<12)throw new IOException("Invalid PTP container length "+len);
        return new Header(len,type,code,tx);
    }

    private void drain(int bytes,int timeout) throws IOException {
        byte[] buf=new byte[Math.min(64*1024,Math.max(1,bytes))]; int remain=bytes;
        while(remain>0){int n=bulkRead(buf,0,Math.min(buf.length,remain),timeout);if(n<=0)throw new EOFException();remain-=n;}
    }

    private void readFully(byte[] out,int off,int len,int timeout) throws IOException {
        int pos=0;
        while(pos<len){int n=bulkRead(out,off+pos,len-pos,timeout);if(n<=0)throw new EOFException("USB camera stopped responding");pos+=n;}
    }

    /*
     * USB reads go through one large receive buffer. Reading a 12-byte PTP header straight from a
     * bulk endpoint fails ("overflow") when the camera sends header + data in one 512/1024-byte
     * packet, and a zero-length packet (sent when a container ends exactly on a packet boundary)
     * used to be mistaken for a dead camera. Buffering handles both.
     */
    // 0.9.2: 16 KB per USB read. Many phones' USB drivers refuse a single 512 KB read outright,
    // which showed up as "USB read failed" before the camera could even open a session.
    private final byte[] rx=new byte[16*1024];
    private int rxPos=0,rxLen=0;

    private int bulkRead(byte[] buffer,int offset,int len,int timeout) throws IOException {
        if(connection==null)throw new IOException("USB camera disconnected");
        if(rxPos>=rxLen){
            int n,zeroPackets=0;
            do{
                n=connection.bulkTransfer(bulkIn,rx,0,rx.length,timeout);
                if(n<0)throw new IOException("USB read failed");
                if(n==0&&++zeroPackets>4)return 0;
            }while(n==0);
            rxPos=0;rxLen=n;
        }
        int k=Math.min(len,rxLen-rxPos);
        System.arraycopy(rx,rxPos,buffer,offset,k);rxPos+=k;return k;
    }

    private void bulkWrite(byte[] buffer,int offset,int len,int timeout) throws IOException {
        int pos=0;
        while(pos<len){
            if(connection==null)throw new IOException("USB camera disconnected");
            int n=connection.bulkTransfer(bulkOut,buffer,offset+pos,len-pos,timeout);
            if(n<=0)throw new IOException("USB write failed"); pos+=n;
        }
    }

    private int[] parseU32Array(byte[] data) throws IOException {
        if(data.length<4)throw new IOException("PTP array is missing its count");
        ByteBuffer b=ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN); long count=Integer.toUnsignedLong(b.getInt());
        if(count>(data.length-4)/4)throw new IOException("PTP array count is invalid");
        int[] out=new int[(int)count]; for(int i=0;i<out.length;i++)out[i]=b.getInt(); return out;
    }

    private PhotoObject parseObjectInfo(int handle,byte[] data) throws IOException {
        if(data.length<53)throw new IOException("ObjectInfo too short");
        ByteBuffer b=ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN);
        int storage=b.getInt(); int format=b.getShort()&0xffff; b.getShort(); long size=Integer.toUnsignedLong(b.getInt());
        b.getShort(); b.getInt(); b.getInt(); b.getInt(); int width=b.getInt(); int height=b.getInt(); b.getInt();
        b.getInt(); b.getShort(); b.getInt(); b.getInt();
        String name=ptpString(b); String capture=ptpString(b); ptpString(b); ptpString(b);
        if(name==null||name.trim().isEmpty())name="OBJECT_"+Integer.toUnsignedString(handle);
        return new PhotoObject(handle,storage,format,size,name,capture,width,height);
    }

    private String ptpString(ByteBuffer b){
        if(!b.hasRemaining())return ""; int chars=b.get()&0xff; if(chars==0)return "";
        int bytes=Math.min(b.remaining(),chars*2); if(bytes<=0)return "";
        byte[] raw=new byte[bytes];b.get(raw); int useful=Math.max(0,raw.length-2);
        return new String(raw,0,useful,StandardCharsets.UTF_16LE).replace("\u0000","").trim();
    }

    private boolean isPhotoName(String name){
        String x=name==null?"":name.toLowerCase(Locale.US);
        return x.endsWith(".jpg")||x.endsWith(".jpeg")||x.endsWith(".nef")||x.endsWith(".nrw")||
                x.endsWith(".dng")||x.endsWith(".tif")||x.endsWith(".tiff")||x.endsWith(".arw")||
                x.endsWith(".cr2")||x.endsWith(".cr3")||x.endsWith(".raf")||x.endsWith(".rw2")||
                x.endsWith(".orf")||x.endsWith(".pef")||x.endsWith(".srw")||x.endsWith(".png");
    }

    private void ensureOpen() throws IOException { if(!isOpen())throw new IOException("USB camera is not connected"); }

    @Override public synchronized void close() {
        try{if(connection!=null&&sessionOpen){try{executeNoData(OP_CLOSE_SESSION);}catch(Exception ignored){}}}catch(Exception ignored){}
        sessionOpen=false;
        if(connection!=null&&ptpInterface!=null){try{connection.releaseInterface(ptpInterface);}catch(Exception ignored){}}
        if(connection!=null)try{connection.close();}catch(Exception ignored){}
        connection=null;ptpInterface=null;bulkIn=null;bulkOut=null;interruptIn=null;device=null;infoCache.clear();rxPos=0;rxLen=0;
    }

    private static final class Header {
        final int length,type,code,tx;
        Header(int length,int type,int code,int tx){this.length=length;this.type=type;this.code=code;this.tx=tx;}
    }
}
