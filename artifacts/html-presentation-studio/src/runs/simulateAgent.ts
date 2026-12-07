import { appendRunEvent, updateRun } from './api';

// The "simulate an agent" demo on /runs: a short scripted run played from the visitor's browser with the run's own
// token, so they can open the run page in another tab and watch it move. It is the same loop a real agent runs: say
// what you are about to do, do it, report.

export type SimulationState = { phase: 'running' | 'done'; text: string };

const DEMO_STEPS = ['Read the brief', 'Draft the change', 'Run the tests', 'Write the report'];
const STEP_MS = 2500;

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(signal.reason);
  const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(timer); reject(signal.reason); };
  signal.addEventListener('abort', onAbort, { once: true });
});

/** Plays the run to the end. Rejects when `signal` aborts or a request fails. */
export async function simulateAgent(run: { id: string; steps: string[]; runToken: string }, onState: (state: SimulationState) => void, signal: AbortSignal) {
  const { id, runToken: token } = run;
  // A run created without planned steps still gets a script, but then there is no checklist to point into.
  const planned = run.steps.length > 0;
  const names = planned ? run.steps : DEMO_STEPS;
  const percent = (done: number) => Math.round((done / names.length) * 100);

  for (let index = 0; index < names.length; index++) {
    const name = names[index]!;
    const step = planned ? { stepIndex: index } : {};

    await updateRun(id, token, { status: 'running', progress: percent(index), ...(planned ? { currentStep: index } : {}) }, signal);
    await appendRunEvent(id, token, { level: 'action', message: `Starting: ${name}`, ...step, data: { demo: true, step: index + 1, of: names.length } }, signal);
    onState({ phase: 'running', text: `Step ${index + 1} of ${names.length}: ${name}` });
    await sleep(STEP_MS, signal);
    await appendRunEvent(id, token, { level: 'info', message: `Finished: ${name}`, ...step, progress: percent(index + 1) }, signal);
  }

  await updateRun(id, token, { status: 'done', progress: 100, summary: 'Simulated run finished: every step completed.' }, signal);
  onState({ phase: 'done', text: 'The simulated run finished.' });
}
