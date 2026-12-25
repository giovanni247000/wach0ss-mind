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
  const dalComputer = indirizzi.filter((indirizzo) => /^(\[[0-9a-f:]+\]|[a-z0-9.-]+):\d{1,5}$/i.test(indirizzo)).slice(0, 4);
  for (const indirizzo of dalComputer) {
    const link = document.createElement('a');
    link.href = `https://${indirizzo}/#/invito/${encodeURIComponent(dati.get('c'))}`;
    link.textContent = `https://${indirizzo}`;
    const voce = document.createElement('li');
    voce.append(link);
    trova('indirizzi').append(voce);
  }
  trova('impronta').textContent = dati.get('fp').slice(0, 16).toUpperCase().replace(/..(?!$)/g, '$&:');
  trova('computer').hidden = dalComputer.length === 0;
  trova('valido').hidden = false;
  trova('rotto').hidden = true;
}
// Un secondo invito aperto nella stessa scheda cambia solo la parte dopo "#".
addEventListener('hashchange', () => location.reload());
