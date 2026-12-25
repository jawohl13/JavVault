import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';

/** Saves a choice and shows it at once; the error stays with the field it is about. */
export function useChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: api.changeSubtitles,
    onSuccess: (next, { account }) => {
      client.setQueryData(['subtitle-programs'], next);
      // Another key can have other models.
      if (account?.key !== undefined) client.removeQueries({ queryKey: ['cloud-models'] });
    },
  });
}

export function Failed({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="m-0 text-sm break-words text-danger">
      {error.message}
    </p>
  );
}
