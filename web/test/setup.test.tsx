import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { BrowserRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { Start } from '../src/components/Setup';
import { calls, server, state } from './server';

function open() {
  window.history.replaceState(null, '', '/settings');
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })}
    >
      <BrowserRouter useTransitions={false}>
        <Start />
      </BrowserRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}
const posted = (url: string) => calls.filter((c) => c.url === url).map((c) => c.body);
const start = () => screen.getByRole('button', { name: 'Start JavVault' });

describe('first start', () => {
  beforeEach(() => {
    state.setup = { needed: true, dataDir: 'C:\\app\\data', dataDirFixed: false };
  });

  it('asks for both folders, then opens the library', async () => {
    const user = open();
    await user.type(await screen.findByLabelText('Title folder'), 'E:\\Videos{Enter}');
    expect(await screen.findByTestId('folder-check')).toHaveTextContent('12 videos found');
    // The suggested data folder is checked along with it.
    expect(await screen.findByTestId('data-check')).toHaveTextContent('can be used');
    expect(posted('/api/setup/data')).toEqual([{ path: 'C:\\app\\data', folder: 'E:\\Videos' }]);
    await user.click(screen.getByRole('radio', { name: 'VR' }));
    await user.click(screen.getByRole('checkbox', { name: 'Only videos with a JAV ID' }));
    await user.click(screen.getByText('Skipped folders: none'));
    await user.type(screen.getByLabelText('Folder to skip'), 'Clips{Enter}');
    expect(await screen.findByText('Skipped folders: Clips')).toBeVisible();
    await user.click(start());
    expect(await screen.findAllByTestId('cover-card')).not.toHaveLength(0);
    expect(posted('/api/setup')).toEqual([
      {
        folder: 'E:\\Videos',
        type: 'vr',
        onlyIds: true,
        skip: ['Clips'],
        dataDir: 'C:\\app\\data',
        sameDrive: false,
      },
    ]);
    expect(window.location.pathname).toBe('/');
  });

  it('needs a new check after a change, and agreement for the same drive', async () => {
    state.sameDrive = true;
    const user = open();
    await user.type(await screen.findByLabelText('Title folder'), 'C:\\Videos{Enter}');
    expect(await screen.findByText(/Your titles are on this drive too/)).toBeVisible();
    expect(start()).toBeDisabled();
    await user.click(screen.getByLabelText('JavVault may write on the drive of my titles'));
    expect(start()).toBeEnabled();
    const data = screen.getByLabelText('Data folder');
    await user.clear(data);
    await user.type(data, 'C:\\old');
    expect(start()).toBeDisabled();
    expect(screen.getByText('Check the data folder first.')).toBeVisible();
    await user.type(data, '{Enter}');
    expect(await screen.findByText(/data of an earlier JavVault/)).toBeVisible();
    // Agreeing was about the other folder.
    expect(screen.getByLabelText('JavVault may write on the drive of my titles')).not.toBeChecked();
  });

  it('also asks when only the program is on the drive of the titles', async () => {
    state.appOnDrive = true;
    const user = open();
    await user.type(await screen.findByLabelText('Title folder'), 'C:\\Videos{Enter}');
    expect(await screen.findByText(/keeps a small settings file/)).toBeVisible();
    expect(start()).toBeDisabled();
    await user.click(screen.getByLabelText('JavVault may write on the drive of my titles'));
    await user.click(start());
    await waitFor(() => expect(posted('/api/setup')).toMatchObject([{ sameDrive: true }]));
  });

  it('shows why a folder is refused, and why starting failed', async () => {
    const user = open();
    const box = await screen.findByLabelText('Title folder');
    await user.type(box, 'E:\\Videos{Enter}');
    await screen.findByTestId('data-check');
    state.folderError = 'JavVault can’t write there.';
    await user.click(start());
    expect(await screen.findByText('JavVault can’t write there.')).toBeVisible();
    state.folderError = 'This folder doesn’t exist.';
    await user.type(box, 'x{Enter}');
    expect(await screen.findByText('This folder doesn’t exist.')).toBeVisible();
    expect(box).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows a data folder that is set outside the app', async () => {
    state.setup = { needed: true, dataDir: 'D:\\fixed', dataDirFixed: true };
    open();
    expect(await screen.findByText('D:\\fixed')).toBeVisible();
    expect(screen.queryByLabelText('Data folder')).toBeNull();
    // Still possible to look again after fixing something.
    await userEvent.click(screen.getAllByRole('button', { name: 'Check' })[1] as HTMLElement);
    expect(await screen.findByTestId('data-check')).toBeVisible();
  });
});

it('opens the app when the server gives no answer about it', async () => {
  server.use(http.get('*/api/setup', () => HttpResponse.json({ error: 'x' }, { status: 404 })));
  open();
  await waitFor(() => expect(screen.getByRole('navigation', { name: 'Main' })).toBeVisible());
});
