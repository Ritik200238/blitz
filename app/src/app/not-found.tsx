import { ButtonLink } from '@/components/ui/button';
import { Wordmark } from '@/components/ui/icons';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center px-5 py-16 sm:px-8">
      <p className="text-brand">
        <Wordmark />
      </p>
      <h1 className="mt-6 text-3xl font-black tracking-tight">There is no page here</h1>
      <p className="mt-3 leading-7 text-ink-2">
        The link may be old or mistyped. Your wallet and anything you earned are not affected.
      </p>
      <div className="mt-8">
        <ButtonLink href="/">Go to the first page</ButtonLink>
      </div>
    </main>
  );
}
