import type { PrepBowlGroup } from '../utils/prepBowls';
import { parseStepBowlTokens, stripStepBowlRefs } from '../utils/prepBowls';

interface StepTextWithBowlsProps {
  text: string;
  miseEnPlaceEnabled: boolean;
  bowlByLetter: Map<string, PrepBowlGroup>;
}

export function StepTextWithBowls({
  text,
  miseEnPlaceEnabled,
  bowlByLetter,
}: StepTextWithBowlsProps) {
  if (!miseEnPlaceEnabled) {
    return <>{stripStepBowlRefs(text)}</>;
  }

  const tokens = parseStepBowlTokens(text);
  return (
    <>
      {tokens.map((tok, i) => {
        if (tok.type === 'text') {
          return <span key={i}>{tok.value}</span>;
        }
        const grp = bowlByLetter.get(tok.letter);
        if (!grp) {
          return (
            <span key={i} className="font-mono text-[0.88em] text-[#6B6056]">
              (Bowl {tok.letter})
            </span>
          );
        }
        return (
          <span
            key={i}
            title={`Bowl ${tok.letter}: ${grp.name}`}
            className={`mx-0.5 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 align-baseline font-mono text-[0.78em] font-semibold leading-tight ${grp.theme.pill}`}
          >
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${grp.theme.dot}`}
            />
            (Bowl {tok.letter})
          </span>
        );
      })}
    </>
  );
}
