#!/bin/bash
# Installa o aggiorna il server di Wach0ss - Mind. Che cosa fa, passo per passo, e le altre opzioni:  bash install.sh --aiuto
exec bash "$(dirname "${BASH_SOURCE[0]}")/server/deploy/install.sh" "$@"
