import { useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

/** Squares of white around the code; cameras need them. */
const EDGE = 4;

/** The code a phone's camera signs in with. It works once: a used one is replaced by the server. */
export function SignInCode({ size }: { size: number }) {
  const { data } = useQuery({
    queryKey: ['sign-in-code'],
    queryFn: api.signInCode,
    refetchInterval: 3000,
    staleTime: 0,
    gcTime: 0,
  });
  const all = (data?.size ?? 0) + 2 * EDGE;
  return (
    <div className="shrink-0 rounded-sm bg-[#fff]" style={{ width: size, height: size }}>
      {data && (
        <svg
          data-testid="remote-qr"
          role="img"
          aria-label="Code for signing in on a phone"
          viewBox={`${-EDGE} ${-EDGE} ${all} ${all}`}
          width={size}
          height={size}
          shapeRendering="crispEdges"
        >
          <path d={data.path} fill="#000" />
        </svg>
      )}
    </div>
  );
}
