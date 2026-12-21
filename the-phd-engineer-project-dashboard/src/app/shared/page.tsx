import { SharedReader } from "@/components/SharedReader";

export const metadata = { title: "Guest Portal", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function SharedPage({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { id } = await searchParams;
  return <SharedReader key={id} id={id && /^[a-f0-9]{32}$/.test(id) ? id : ""} />;
}
