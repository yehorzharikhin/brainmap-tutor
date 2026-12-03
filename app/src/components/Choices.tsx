/** A setting's choices as words, one of them chosen (Settings rows, the theme picker's Motion). */
export function Choices<T extends string | number | boolean>({ label, value, options, onPick }: { label: string; value: T; options: Array<[T, string, string?]>; onPick(value: T): void }) {
  return (
    <div className="word-choices" role="radiogroup" aria-label={label}>
      {options.map(([id, name, note]) => (
        <button key={String(id)} role="radio" aria-checked={value === id} className="word-choice" title={note} onClick={() => onPick(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}
