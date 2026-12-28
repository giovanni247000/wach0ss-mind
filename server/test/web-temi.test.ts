import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { startNass } from './help.ts';
import { page, set } from './web-dom.ts';
import { byId, go, openWeb, shows } from './web-real.ts';

// I temi della pagina: si leggono tutti, si scelgono nel profilo, e valgono per questo browser.

const css = (name: string): string => readFileSync(new URL(`../admin/css/${name}.css`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** I colori di un tema: ciò che dicono tutte le regole che lo nominano, l'ultima per ultima. */
function colors(sheet: string, theme: string): Record<string, string> {
  const rules = [...sheet.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, names]) => names!.split(',').some((name) => name.trim() === `[data-theme=${theme}]`));
  return Object.fromEntries(rules.flatMap(([, , body]) => [...body!.matchAll(/--([\w-]+):\s*(#[0-9a-f]{3,6})\b/g)].map(([, name, value]) => [name!, value!])));
}
function luminance(hex: string): number {
  const digits = hex.length === 4 ? [...hex.slice(1)].map((digit) => digit + digit).join('') : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(digits.slice(at, at + 2), 16) / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const contrast = (a: string, b: string): number => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
};
const themes = (): string[] => [...readFileSync(new URL('../admin/js/themes.js', import.meta.url), 'utf8').matchAll(/\['(\w+)', '\w+'\]/g)].map((match) => match[1]!);

test('ogni tema ha tutti i suoi colori, e i testi si leggono', () => {
  const [base, sheet] = [css('base'), css('themes')];
  assert.ok(themes().length > 4);
  const wanted = Object.keys(colors(base, 'mind')).sort();
  for (const theme of themes()) {
    const own = theme === 'mind' ? colors(base, theme) : colors(sheet, theme);
    assert.deepEqual(Object.keys(own).sort(), wanted, theme);
    for (const [ink, ground, least] of [
      ['text', 'page', 7], ['text', 'side', 7], ['soft', 'page', 4.5], ['soft', 'side', 4.5], ['accent', 'page', 4.5], ['accent', 'side', 4.5], ['danger', 'page', 4.5], ['warn', 'page', 4.5],
      ['warn', 'warn-page', 4.5], ['on', 'accent', 4.5], ['on', 'danger', 4.5], ['edge', 'page', 3],
    ] as const) assert.ok(contrast(own[ink]!, own[ground]!) >= least, `${theme}: ${ink} su ${ground} ${contrast(own[ink]!, own[ground]!).toFixed(2)}`);
  }
});

test('il tema si sceglie nel profilo, vale subito e resta per questo browser, anche per chi entra dopo', async (t) => {
  const nass = await startNass(t);
  const [anna, marco] = [nass.user('anna', { role: 'admin' }), nass.user('marco')];
  const worn = () => page.document.documentElement.dataset['theme'];
  const picked = () => themes().filter((theme) => byId(`c-theme-${theme}`).checked);
  // Un'altra scheda lo ha cambiato: il browser lo dice, e la pagina si riveste.
  const elsewhere = (values: object) => { page.lasting.set('nass.preferenze.pagina', JSON.stringify(values)); page.window.fire('storage', { key: 'nass.preferenze.pagina' }); };

  await openWeb(t, nass, anna, '#/profilo');
  await shows('Aspetto');
  assert.deepEqual([worn(), picked()], [undefined, ['mind']], 'finché nessuno sceglie è la pagina di sempre');
  set(byId('c-theme-wach0ss'), true);
  assert.deepEqual([worn(), picked()], ['wach0ss', ['wach0ss']]);
  await go('#/file');
  await go('#/profilo');
  assert.deepEqual(picked(), ['wach0ss']);

  await openWeb(t, nass, marco, '#/profilo');
  assert.deepEqual([worn(), picked()], ['wach0ss', ['wach0ss']]);
  elsewhere({ theme: 'aurora' });
  assert.equal(worn(), 'aurora');
  elsewhere({ theme: 'di una versione futura' });
  assert.equal(worn(), undefined);
  set(byId('c-theme-bosco'), true);
  set(byId('c-theme-mind'), true);
  assert.deepEqual([worn(), picked()], [undefined, ['mind']]);
});
