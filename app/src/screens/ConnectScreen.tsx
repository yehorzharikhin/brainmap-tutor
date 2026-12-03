import { ConnectAi } from '../components/ConnectAi';
import { useConnect } from '../lib/connect';

/**
 * "Connect your AI" (A18, S-107): the first screen while no model is
 * connected, and where any AI action without one lands. A title, the
 * choices with a way to put it off beside them, and Test connection. A test
 * that passes says Connected for a moment, then carries on with what asked.
 */
export function ConnectScreen() {
  const pending = useConnect((s) => s.pending);
  const carryOn = useConnect((s) => s.carryOn);
  const later = () => (pending ? useConnect.getState().cancel() : useConnect.getState().later());

  return (
    <main className="first connect-screen">
      <div className="first-col">
        <h1 className="first-title">Connect your AI</h1>
        <p className="first-lead">{pending ? `${pending.reason} needs an AI. Brain carries on where you were.` : 'Brain teaches with your own AI.'}</p>
        <ConnectAi next={{ run: carryOn }} later={{ label: pending ? 'Not now' : 'Connect later', run: later }} />
      </div>
    </main>
  );
}
