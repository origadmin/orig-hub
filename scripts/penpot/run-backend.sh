#!/usr/bin/env bash
# Workaround for local penpotapp/backend image: its `-jar` launch isolates the
# PostgreSQL JDBC driver from Hikari's DriverManager. Using `-cp` with
# clojure.main -m app.main loads the same classes/namespaces with correct
# classloader visibility. No application code is changed.
set -e
cd /opt/penpot/backend
exec /opt/jre/bin/java \
  -Dim4java.useV7=true \
  -Djava.util.logging.manager=org.apache.logging.log4j.jul.LogManager \
  -Dlog4j2.configurationFile=log4j2.xml \
  -XX:-OmitStackTraceInFastThrow \
  --sun-misc-unsafe-memory-access=allow \
  --enable-native-access=ALL-UNNAMED \
  --enable-preview \
  -cp penpot.jar clojure.main -m app.main
