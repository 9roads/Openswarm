export default function Headline({ text }: { text: string }) {
  const [opening, followup] = text.split('\n')
  return (
    <>
      {opening}
      {followup && <span className="bn-followup">{followup}</span>}
    </>
  )
}
