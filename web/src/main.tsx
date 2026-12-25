import '@fontsource/shippori-mincho-b1/700.css';
import '@fontsource/shippori-mincho-b1/800.css';
import '@fontsource/zen-kaku-gothic-new/400.css';
import '@fontsource/zen-kaku-gothic-new/500.css';
import '@fontsource/zen-kaku-gothic-new/700.css';
import '@fontsource-variable/m-plus-1-code';
import './styles/theme.css';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { Crash } from './components/Crash';
import { Start } from './components/Setup';
import { isRemote } from './lib/session';
import { RemoteStart } from './remote/SignIn';

const client = new QueryClient({
  defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: 1 } },
});

const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <StrictMode>
      <QueryClientProvider client={client}>
        {/* No transitions: the search box lives in the URL, and a late update would eat keystrokes. */}
        <BrowserRouter useTransitions={false}>
          <Crash>{isRemote() ? <RemoteStart /> : <Start />}</Crash>
        </BrowserRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}
