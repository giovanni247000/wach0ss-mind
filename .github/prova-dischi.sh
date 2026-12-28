#!/bin/bash
# Prova la pagina «Dischi» su un computer intero, con dischi USB che si attaccano e si strappano: vedi prova-dischi.ts. Solo su un computer di GitHub, che poi si butta.
#
#   bash .github/prova-dischi.sh debian-13 sposta
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
WORK=${RUNNER_TEMP:?}/computer
declare -A IMAGES=(
  [debian-12]=https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-generic-amd64.qcow2
  [debian-13]=https://cloud.debian.org/images/cloud/trixie/latest/debian-13-generic-amd64.qcow2
  [ubuntu-22.04]=https://cloud-images.ubuntu.com/jammy/current/jammy-server-cloudimg-amd64.img
  [ubuntu-24.04]=https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img
  [ubuntu-26.04]=https://cloud-images.ubuntu.com/resolute/current/resolute-server-cloudimg-amd64.img
)

mkdir -p "$WORK"
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends qemu-system-x86 qemu-utils cloud-image-utils openssh-client exfatprogs dosfstools ntfs-3g hfsprogs cryptsetup-bin >/dev/null
sudo chmod 666 /dev/kvm
curl -fsSL --retry 3 -o "$WORK/immagine.qcow2" "${IMAGES[$1]}"
qemu-img create -q -f qcow2 -F qcow2 -b "$WORK/immagine.qcow2" "$WORK/sistema.qcow2" 32G
ssh-keygen -q -t ed25519 -N '' -f "$WORK/chiave"
# La versione che le persone hanno già installato: da lì si aggiorna.
git fetch -q --depth=1 origin aa3f1065ec3f3b377228ab36603cb6a5efb383b5
mkdir -p "$WORK/pubblicata"
git archive FETCH_HEAD | tar -x -C "$WORK/pubblicata"
exec node --disable-warning=ExperimentalWarning .github/prova-dischi.ts "$WORK" "${@:2}"
