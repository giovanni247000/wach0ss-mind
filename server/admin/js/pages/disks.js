import { diskPage } from '../disks/browse.js';
import { openDesk } from '../disks/desk.js';
import { allDisks } from '../disks/page.js';
import { failure } from '../parts.js';

/** Dischi: ciò che è collegato al server, a che cosa serve, e che cosa se ne può fare. Con un disco nell'indirizzo, che cosa contiene. */
export function disks(/** @type {import('../parts.js').Page} */ page) {
  /** @type {{ update: () => void, close: () => void }} */
  let view;
  let { params } = page;
  /** Al posto della pagina c'è un errore: appena si sa qualcosa la si rifà. */
  let isBroken = false;
  const show = () => {
    isBroken = false;
    view?.close();
    view = params.length ? diskPage(desk, params) : allDisks(desk);
    view.update();
  };
  const retry = () => {
    show();
    void desk.load();
  };
  const desk = openDesk(page, {
    ondraw: () => (isBroken && desk.answer ? show() : view.update()),
    onfail: (error) => {
      isBroken = true;
      page.body.replaceChildren(failure(error, retry));
    },
  });
  page.onroute((next) => {
    params = next;
    if (isBroken) retry();
    else show();
    page.top();
  });
  show();
}
