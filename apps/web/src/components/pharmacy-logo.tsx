const LOGO: [RegExp, string][] = [
  [/ahumada/i, "ahumada"],
  [/cruz ?verde/i, "cruzverde"],
  [/salcobrand/i, "salcobrand"],
  [/meki/i, "meki"],
];

/** Logo de la farmacia. Decorativo: su nombre siempre va escrito al lado. */
export function PharmacyLogo({ store }: { store: string }) {
  const id = LOGO.find(([re]) => re.test(store))?.[1];
  if (!id) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/farmacias/${id}.png`} alt="" width={36} height={36} loading="lazy" className="size-9 shrink-0 rounded-[8px] border bg-white object-contain" />;
}
