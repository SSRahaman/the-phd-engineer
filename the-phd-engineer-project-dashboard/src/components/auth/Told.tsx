/** A sentence from the server that names a command in backticks, with the command set as code. */
export function Told({ text }: { text: string }) {
  return <>{text.split("`").map((part, i) => (i % 2 ? <code key={i} className="code">{part}</code> : part))}</>;
}
