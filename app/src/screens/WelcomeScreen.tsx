import { useEffect, useRef, useState } from 'react';
import { ExampleMap } from '../components/ExampleMap';
import { Building } from '../components/Building';
import { useFileDrop } from '../components/MapComposer';
import { SourceBox, usePasteFiles, useSourceState } from '../components/SourceBox';
import { useConnect } from '../lib/connect';
import { useLearn } from '../lib/learn';
import { useMapEdit } from '../lib/mapedit';
import { useApp } from '../lib/store';

/**
 * A learner with an empty map (A16, S-110; Phase 9: every newcomer starts here):
 * what they know and what they are studying (words, voice, files, a web page)
 * and one button. Their model draws a first map, shown as a preview before it
 * is kept; with nothing said it draws a broad one. "See an example map" shows
 * a made-up student's map to look around in; nothing of it is theirs.
 */
export function WelcomeScreen() {
  const drafting = useMapEdit((s) => s.drafting);
  const error = useMapEdit((s) => s.error);
  const stop = useMapEdit((s) => s.stop);
  const loadAi = useLearn((s) => s.loadAi);
  const navigate = useApp((s) => s.navigate);
  const drop = useFileDrop();
  const paste = usePasteFiles();
  const { reading } = useSourceState();
  // S-207: the word "map" shows an example map while it is pointed at (or focused, or tapped).
  const [example, setExample] = useState(false);
  // "See an example map": the example to move around in, the words put away.
  const [exploring, setExploring] = useState(false);
  const leave = () => {
    setExploring(false);
    useApp.getState().select(null);
  };
  useEffect(() => {
    if (!exploring) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && leave();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [exploring]);
  // A pointer passing over the word does not flash the map: it shows after a short rest.
  const rest = useRef<number | undefined>(undefined);
  const hover = (on: boolean) => {
    window.clearTimeout(rest.current);
    if (on) rest.current = window.setTimeout(() => setExample(true), 140);
    else setExample(false);
  };

  useEffect(() => {
    void loadAi();
  }, [loadAi]);

  const build = async () => {
    const store = useMapEdit.getState();
    // No model yet: "Connect your AI" first, then the map is built.
    if (!store.openComposer('build')) {
      useConnect.setState({ pending: { reason: 'Build my map', then: () => void build() } });
      return;
    }
    if (await store.draft()) navigate('graph');
  };

  if (drafting) return <Building drafting={drafting} onStop={stop} />;

  return (
    <main className="first build" data-example={example || undefined} data-exploring={exploring || undefined} {...drop} onPaste={paste}>
      <ExampleMap shown={example || exploring} explore={exploring} />
      {exploring && (
        <div className="example-bar" role="region" aria-label="Example map">
          <p>
            <strong>An example map.</strong> Drag and zoom to look around.
          </p>
          <button className="btn btn-primary" onClick={leave}>
            Build my map
          </button>
        </div>
      )}
      <div className="first-col" hidden={exploring}>
        <h1 className="first-title">
          Build your{' '}
          <span
            className="example-word"
            tabIndex={0}
            role="button"
            aria-label="map: show an example"
            onPointerEnter={(e) => e.pointerType === 'mouse' && hover(true)}
            onPointerLeave={(e) => e.pointerType === 'mouse' && hover(false)}
            onFocus={() => setExample(true)}
            onBlur={() => setExample(false)}
            onClick={(e) => e.detail > 0 && window.matchMedia('(hover: none)').matches && setExample((on) => !on)}
          >
            map
          </span>
        </h1>
        <p className="first-lead">What do you already know, and what are you studying?</p>
        <SourceBox label="What you know and study" rows={4} placeholder="What you know well, your courses and exams, what you want to learn next…" onSubmit={() => void build()} />
        {drop['data-drop'] && <p className="drop-hint">Drop to attach</p>}
        {error && <p className="dialog-error">{error}</p>}
        <div className="first-actions">
          <button className="btn btn-primary" onClick={() => void build()} disabled={reading}>
            Build my map
          </button>
          <button className="text-button" onClick={() => setExploring(true)}>
            See an example map
          </button>
          <button className="text-button first-skip" onClick={() => navigate('learn')} title="Start learning without a map; you can build it any time">
            Skip
          </button>
        </div>
      </div>
    </main>
  );
}
