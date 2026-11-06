import { NextResponse } from 'next/server';

/**
 * Catch-all deny. Any route that is not explicitly implemented is refused
 * here rather than being hidden behind a disabled button, so payment,
 * customer-record, email, token-minting and supplier-write shapes have no
 * reachable implementation in this sandbox at all.
 */
export const dynamic = 'force-dynamic';

function blocked() {
  return NextResponse.json(
    {
      sandbox: true,
      error:
        'This endpoint is not implemented. Use the available trip and supplier checkout flows.',
    },
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}

export { blocked as GET, blocked as POST, blocked as PUT, blocked as PATCH, blocked as DELETE, blocked as OPTIONS, blocked as HEAD };
