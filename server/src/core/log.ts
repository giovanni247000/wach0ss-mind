export type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export interface Log {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

// Una riga per messaggio su stderr: data e ora le aggiunge journald.
export function createLog(level: Level | 'silent'): Log {
  const write = (l: Level) => (message: string, data?: unknown): void => {
    if (level === 'silent' || ORDER[l] < ORDER[level]) return;
    const extra = data === undefined ? '' : ` ${data instanceof Error ? (data.stack ?? data.message) : JSON.stringify(data)}`;
    process.stderr.write(`${l.toUpperCase().padEnd(5)} ${message}${extra}\n`);
  };
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
}
