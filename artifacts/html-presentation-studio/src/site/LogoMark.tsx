/** The AgenticWeb.Tools mark, "Both sides": an agent (square) and a human (circle) sharing one bench. Same artwork as
 *  public/favicon.svg. Decorative; the surrounding link or heading carries the name. */
export function LogoMark({ size = 32, className }: { size?: number; className?: string }) {
  return <svg className={className} width={size} height={size} viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false">
    <rect width="64" height="64" rx="14" fill="#DF6545" />
    <rect x="12" y="15" width="17" height="17" rx="3.5" fill="#302832" />
    <circle cx="44" cy="23.5" r="9" fill="#FFF8F0" />
    <path d="M9 42.5H55M16.5 42.5V51M47.5 42.5V51" stroke="#FFF8F0" strokeWidth="5.5" strokeLinecap="round" />
  </svg>;
}
