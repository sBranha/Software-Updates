# NewsWire release shrinking.
# Keep every NewsWire class and member exactly as written (activities, services,
# workers, car screens, widget, test hooks), and keep readable names in crash logs.
-keep class com.newswave.live.** { *; }
-dontobfuscate
-keepattributes SourceFile,LineNumberTable,*Annotation*,Signature,InnerClasses,EnclosingMethod

# Car App Library and media session use their own consumer rules; be explicit anyway.
-keep class androidx.car.app.** { *; }
-keep class android.support.v4.media.** { *; }
-keep class androidx.media.** { *; }

# Compile-time-only annotations referenced by Guava.
-dontwarn com.google.errorprone.annotations.**
-dontwarn com.google.j2objc.annotations.**
-dontwarn javax.annotation.**
-dontwarn org.checkerframework.**
-dontwarn sun.misc.Unsafe
-dontwarn java.lang.ClassValue
