/**
 * One finished month in review (founder, 2026-12-08): the program's at
 * /review/program/:month, the Engine's at /review/engine/:month. Opened from
 * the "Month in review" list on the profile page. Code only: see
 * lib/monthReview.ts.
 */
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import type { Session } from '@supabase/supabase-js';
import { ChevronLeft } from 'lucide-react';
import Nav from '../components/Nav';
import { EngineReviewView, ProgramReviewView } from '../components/MonthReview';
import { loadReview, type EngineReview, type ProgramReview } from '../lib/monthReview';

type Loaded = { kind: 'program'; review: ProgramReview } | { kind: 'engine'; review: EngineReview } | { kind: 'none' };

export default function MonthReviewPage({ session: _session }: { session: Session }) {
  const navigate = useNavigate();
  const { kind, month } = useParams<{ kind: string; month: string }>();
  const [navOpen, setNavOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setLoaded(null);
    setError(null);
    const n = Number(month);
    if ((kind !== 'program' && kind !== 'engine') || !Number.isInteger(n) || n < 1) {
      setLoaded({ kind: 'none' });
      return;
    }
    const ask = kind === 'program'
      ? loadReview('program', n).then((review): Loaded => (review ? { kind: 'program', review } : { kind: 'none' }))
      : loadReview('engine', n).then((review): Loaded => (review ? { kind: 'engine', review } : { kind: 'none' }));
    ask.then((l) => { if (live) setLoaded(l); }, () => { if (live) setError("We couldn't load this review. Please try again."); });
    return () => { live = false; };
  }, [kind, month]);

  return (
    <div className="app-layout">
      <Nav isOpen={navOpen} onClose={() => setNavOpen(false)} />
      <div className="main-content">
        <header className="page-header">
          <button className="menu-btn" aria-label="Back to profile" onClick={() => navigate('/profile')}>
            <ChevronLeft size={20} />
          </button>
          <h1>Month in review</h1>
        </header>
        <div className="page-body">
          {error ? <div className="empty-state"><p>{error}</p></div>
            : !loaded ? <div className="page-loading"><div className="loading-pulse" /></div>
            : loaded.kind === 'program' ? <ProgramReviewView review={loaded.review} />
            : loaded.kind === 'engine' ? <EngineReviewView review={loaded.review} />
            : <div className="empty-state"><p>There is no review for that month.</p></div>}
        </div>
      </div>
    </div>
  );
}
