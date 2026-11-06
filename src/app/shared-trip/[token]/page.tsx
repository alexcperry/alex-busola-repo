import SharedTripView from '@/components/SharedTripView';

export const metadata = { title: 'Shared itinerary · Busola', robots: { index: false, follow: false } };
export default function SharedTripPage({ params }: { params: { token: string } }) {
  return <SharedTripView token={params.token} />;
}
