#!/bin/sh
# Dà a Mind il certificato pubblico ottenuto con certbot, che solo root può leggere. Si indica una volta sola:
#
#   sudo certbot certonly --standalone -d casa.esempio.it --deploy-hook /opt/nass/deploy/certificato.sh
#
# certbot lo ripete da solo a ogni rinnovo, e il server si accorge del certificato nuovo entro un'ora.
set -eu

from=${RENEWED_LINEAGE:?"Questo script lo chiama certbot, con --deploy-hook"}
to=/etc/nass/tls
install -d -o root -g nass -m 750 "$to"
install -o root -g nass -m 640 "$from/fullchain.pem" "$to/cert.pem"
install -o root -g nass -m 640 "$from/privkey.pem" "$to/key.pem"
