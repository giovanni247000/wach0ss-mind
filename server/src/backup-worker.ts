import { workerData } from 'node:worker_threads';
import { seal } from './backup.ts';

seal(workerData as string);
