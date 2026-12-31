export const CONTACT = 'spswork01@gmail.com';

const link = 'inline-flex items-center min-h-[44px] underline underline-offset-4 decoration-2 hover:text-signal';

/** Privacy, terms and contact, the same in every footer. */
export const SiteLinks = () => (
  <nav aria-label="About UCSS" className="flex flex-wrap gap-x-5">
    <a className={link} href="/privacy.html">Privacy</a>
    <a className={link} href="/terms.html">Terms</a>
    <a className={link} href={`mailto:${CONTACT}`}>Contact</a>
  </nav>
);
