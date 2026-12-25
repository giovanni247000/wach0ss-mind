import { posix } from 'node:path';

// I moduli della pagina web in un file solo, senza strumenti da installare. Vale per come sono scritti qui, ed è ciò che si controlla: ognuno importa per nome da altri moduli della pagina,
// esporta solo dichiarazioni, e nessuno dipende da sé stesso passando per altri. Così ciascuno può diventare una funzione, eseguita una volta dopo quelli da cui dipende.

/** `sources`: il testo di ogni modulo, con il suo indirizzo. Se qualcosa non torna si ferma con un errore, invece di preparare una pagina che non parte. */
export function joinModules(sources: Map<string, string>, entry: string): string {
  const done = new Map<string, { name: string; exports: Set<string> }>();
  const open = new Set<string>();
  const parts: string[] = [];

  const add = (path: string): void => {
    const source = sources.get(path);
    if (source === undefined) throw new Error(`${path} non esiste`);
    if (open.has(path)) throw new Error(`${path} dipende da sé stesso: ${[...open].join(', ')}`);
    open.add(path);
    const exports = new Set<string>();
    const code = source
      .replace(/^import \{([^{}]*)\} from '(\.[^']+)';$/gm, (_line, list: string, from: string) => {
        const target = posix.join(posix.dirname(path), from);
        if (!done.has(target)) add(target);
        const { name, exports: offered } = done.get(target)!;
        const names = list.split(',').map((one) => one.trim()).filter(Boolean).map((one) => one.split(/\s+as\s+/) as [string, string?]);
        for (const [wanted] of names) if (!offered.has(wanted)) throw new Error(`${path}: ${target} non esporta ${wanted}`);
        // Le righe restano quante erano: un errore si ritrova.
        return `const { ${names.map(([wanted, here]) => (here ? `${wanted}: ${here}` : wanted)).join(', ')} } = ${name};${'\n'.repeat(list.split('\n').length - 1)}`;
      })
      .replace(/^export (?=(?:const|class|(?:async )?function\*?) (\w+))/gm, (_line, name: string) => {
        exports.add(name);
        return '';
      });
    const left = /^(?:import|export)\b.*/m.exec(code);
    if (left) throw new Error(`${path}: non si sa unire «${left[0]}»`);
    const name = `__${done.size}`;
    parts.push(`// ${path}\nconst ${name} = (() => {\n${code}\nreturn { ${[...exports].join(', ')} };\n})();\n`);
    done.set(path, { name, exports });
    open.delete(path);
  };

  add(entry);
  return parts.join('');
}
