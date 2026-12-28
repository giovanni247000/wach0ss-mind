#!/bin/bash
# Elimina Mind da questo computer: il programma, i file di tutti e ogni traccia. Prima dice che cosa sta per togliere, e va avanti solo se glielo scrivi.
exec bash "$(dirname "${BASH_SOURCE[0]}")/server/deploy/install.sh" --elimina "$@"
