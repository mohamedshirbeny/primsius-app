# The companion is a single activity with no reflection or serialization, so the
# default Android rules are enough. Keep the entry points explicitly so a future
# refactor cannot silently strip them.
-keep class com.primsius.companion.MainActivity { *; }
-keep class com.primsius.companion.SessionStore { *; }
-keep class com.primsius.companion.CompanionProtocol { *; }
-keepattributes SourceFile,LineNumberTable
