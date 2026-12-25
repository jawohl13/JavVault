import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { Crash } from '../src/components/Crash';

const Broken = () => {
  throw new Error('p.cloud is undefined');
};

it('says what to do instead of showing an empty page', () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  render(
    <Crash>
      <Broken />
    </Crash>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent(/close it completely.*p\.cloud is undefined/);
  expect(screen.getByRole('button', { name: 'Reload' })).toBeVisible();
});
