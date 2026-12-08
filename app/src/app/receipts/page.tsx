// Every paid task, for anyone to browse: the public record PRD section 11 asks for ("real paid tasks,
// with public receipts"). Each row opens the same receipt page a worker gets.
import type { Metadata } from 'next';
import { ReceiptsList } from '@/components/receipts-list';

export const metadata: Metadata = {
  title: 'Every paid task',
  description: 'Every task Blitz has paid, newest first, each with its receipt. Practice money.',
};

export default function ReceiptsPage() {
  return <ReceiptsList />;
}
