/**
 * The small line drawn on the Training Log. Drawing only: the values are the server's.
 * (The adherence, lift and skill cards that sat here were mounted by no member page
 * and are removed; the admin page has its own.)
 */

export function Sparkline({ values, width = 180, height = 36 }: { values: number[]; width?: number; height?: number }) {
  if (values.length === 0) return null;
  if (values.length === 1) {
    return (
      <svg width={width} height={height}>
        <circle cx={width / 2} cy={height / 2} r={3} fill="var(--accent)" />
      </svg>
    );
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = Math.max(max - min, 1);
  const pad = 4;
  const innerH = height - pad * 2;
  const innerW = width - pad * 2;
  const coords = values.map((v, i) => {
    const x = pad + (i / Math.max(values.length - 1, 1)) * innerW;
    const y = pad + (1 - (v - min) / range) * innerH;
    return [x, y] as const;
  });
  const path = coords.map((c, i) => (i === 0 ? `M ${c[0]} ${c[1]}` : `L ${c[0]} ${c[1]}`)).join(' ');
  const lastCoord = coords[coords.length - 1];
  return (
    <svg width={width} height={height} style={{ overflow: 'visible' }}>
      <path d={path} stroke="var(--accent)" strokeWidth={1.5} fill="none" />
      <circle cx={lastCoord[0]} cy={lastCoord[1]} r={3} fill="var(--accent)" />
    </svg>
  );
}
