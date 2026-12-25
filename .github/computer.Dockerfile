# Un computer con Debian appena installato, acceso con systemd: Raspberry Pi OS è una Debian. Serve solo a prova-installazione.sh, non a chi usa Mind:
# per quello c'è server/deploy/Dockerfile.
ARG DEBIAN=13
FROM debian:${DEBIAN}

# Le immagini di Docker vietano ai servizi di partire quando si installano: un computer vero no.
RUN rm -f /usr/sbin/policy-rc.d \
 && apt-get update \
 && apt-get install -y --no-install-recommends systemd systemd-sysv udev dbus sudo git ca-certificates \
 && useradd --create-home --shell /bin/bash prova \
 && echo 'prova ALL=(ALL) NOPASSWD: ALL' >/etc/sudoers.d/prova

STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
