#!/bin/sh
# Annuncia il server nella rete di casa con Bonjour: l'app lo trova da sola, anche dopo che il router gli ha cambiato indirizzo.
# Lo chiama nass.service a ogni accensione, con le voci di nass.env nell'ambiente. avahi si accorge da solo del file nuovo.
set -eu

folder=/etc/avahi/services
[ -d "$folder" ] && [ -n "${NASS_SERVER_ID:-}" ] || exit 0

# Il servizio gira con una maschera più stretta, ma questo file lo deve leggere avahi.
umask 022
cat >"$folder/nass.nuovo" <<END
<?xml version="1.0" standalone="no"?>
<!DOCTYPE service-group SYSTEM "avahi-service.dtd">
<service-group>
  <name replace-wildcards="yes">Mind su %h</name>
  <service>
    <type>_nass._tcp</type>
    <port>${NASS_PORT:-8443}</port>
    <txt-record>id=$NASS_SERVER_ID</txt-record>
    <txt-record>v=1</txt-record>
  </service>
</service-group>
END

# Se non è cambiato nulla si lascia stare: avahi lo annuncerebbe da capo ogni volta.
if cmp -s "$folder/nass.nuovo" "$folder/nass.service"; then
  rm "$folder/nass.nuovo"
else
  mv "$folder/nass.nuovo" "$folder/nass.service"
fi
