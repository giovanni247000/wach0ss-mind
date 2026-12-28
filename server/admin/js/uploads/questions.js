import { asked, personalNotes } from '../archive.js';
import { dialog, toast } from '../dialogs.js';
import { h } from '../dom.js';
import { counted, number } from '../format.js';
import { form } from '../forms.js';
import { classField } from './class-field.js';

// Ciò che si chiede a chi guarda i caricamenti. Le finestre restano aperte cambiando pagina, come i caricamenti.

/** @typedef {import('./queue.js').Job} Job */

/** @returns {import('./jobs.js').Questions} */
export function questionsOn(/** @type {import('../parts.js').Context} */ context, /** @type {import('./queue.js').Queue} */ queue) {
  /** @type {import('./jobs.js').Questions} */
  const questions = {
    async cancel(jobs) {
      const [{ name, state, remedy }] = jobs;
      const isOne = jobs.length === 1;
      const sure = isOne && remedy === 'none' && state === 'failed' ? true : await dialog(isOne ? `Rinunciare a “${name}”?` : `Rinunciare a ${counted(jobs.length, 'file', 'file')}?`, (close) => [
        h('p', {}, isOne ? 'Il file resta sul computer: puoi caricarlo di nuovo quando vuoi.' : 'I file restano sul computer: puoi caricarli di nuovo quando vuoi.'),
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'danger', onclick: () => close(true) }, 'Rinuncia'),
          h('button', { type: 'button', autofocus: true, onclick: () => close(false) }, isOne ? 'Continua a caricarlo' : 'Continua a caricarli')),
      ], { stays: 'session' });
      // «Continua» vale anche per quelli che si erano fermati.
      if (sure === false && isOne && state === 'failed' && remedy === 'classes') return questions.reclass(jobs[0]);
      if (sure === false) return queue.retry(jobs.filter((job) => job.remedy === 'retry'));
      if (!sure) return;
      const late = await queue.drop(jobs);
      if (late.length) toast(late.length === 1 ? `“${late[0].name}” era già arrivato: è tra i tuoi file` : `${number(late.length)} file erano già arrivati: sono tra i tuoi file`);
    },
    async reclass(job) {
      const open = new AbortController();
      const jobs = queue.companions(job);
      const field = classField(context, { notes: personalNotes, onpick: () => {}, signal: AbortSignal.any([open.signal, context.signal]) });
      await dialog('Scegli altre classi', (close) => [jobs.length > 1 && h('p', { class: 'hint' }, `Vale per tutti i ${number(jobs.length)} file fermi per lo stesso motivo.`), form({
        fields: [field], submit: 'Carica', actions: [h('button', { type: 'button', onclick: () => close() }, 'Annulla')],
        send: async () => {
          const { class_ids: classIds, subclass_ids: subclassIds } = asked(context.classes, field.value);
          queue.reclass(jobs, classIds, subclassIds);
          close();
        },
      }, field.element)], { stays: 'session' });
      open.abort();
    },
  };
  return questions;
}
