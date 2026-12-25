// I dati dell'invito stanno dopo "#": il browser non li manda al sito, li legge solo questa pagina.

const dati = new URLSearchParams(location.hash.slice(1));
const indirizzi = dati.getAll('h');
const valido = indirizzi.length > 0 && /^[0-9a-f]{64}$/i.test(dati.get('fp') ?? '') && Boolean(dati.get('c'));

if (valido) {
  const trova = (id) => document.getElementById(id);
  const invito = 'nass://invite?' + location.hash.slice(1);
  trova('nome').textContent = dati.get('n') || 'Mind';
  trova('indirizzo').textContent = indirizzi[0];
  trova('apri').href = invito;
  trova('copia').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(invito);
      trova('copia').textContent = 'Copiato';
    } catch {
      trova('copia').textContent = "Copia a mano l'indirizzo di questa pagina";
    }
  });
  trova('valido').hidden = false;
  trova('rotto').hidden = true;
}
// Un secondo invito aperto nella stessa scheda cambia solo la parte dopo "#".
addEventListener('hashchange', () => location.reload());
