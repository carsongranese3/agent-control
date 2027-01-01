/** Context meter (specs/round-four.md 10): how full a chat's context is: at its last Stop, or as the status line last reported during a turn. Amber from 70, red from 85. */
export function ContextMeter({ value }: { value: number }) {
  return (
    <span className="ctx mono" data-level={value >= 85 ? 'full' : value >= 70 ? 'high' : undefined} role="meter" aria-label="Context"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={`${value}% full`} title={`Context ${value}% full. Hand off before it fills.`}>
      <span className="ctxbar" aria-hidden="true"><span style={{ width: `${value}%` }} /></span>{value}%
    </span>
  )
}
