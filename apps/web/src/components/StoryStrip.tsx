export interface Story { tone: 'good' | 'bad' | 'plain'; what: string; why: string; without: string }

/** After every action: what happened, why, and what you would face without it. */
export function StoryStrip({ story }: { story: Story }) {
  const parts = [
    ['What happened', story.what, story.tone === 'bad' ? 'bg-crane-deep text-white' : story.tone === 'good' ? 'bg-go text-white' : 'bg-ink text-white'],
    ['Why', story.why, 'bg-white'],
    ['Without this', story.without, 'bg-sea-pale'],
  ] as const;
  return (
    <section aria-live="polite" aria-label="What just happened" className="grid md:grid-cols-[1.15fr_1.25fr_1fr]">
      {parts.map(([title, text, look], i) => (
        <div key={title + text} className={`${look} px-4 sm:px-6 py-5 overflow-hidden`}>
          <div className="rise" style={{ animationDelay: `${i * 90}ms` }}>
            <h3 className="text-xl">{title}</h3>
            <p className="mt-1.5 text-[15px] leading-snug max-w-[60ch] [overflow-wrap:anywhere]">{text}</p>
          </div>
        </div>
      ))}
    </section>
  );
}
