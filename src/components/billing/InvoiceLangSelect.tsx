/** German / English for one invoice or cost estimate (the default comes from the invoice details) */
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { InvoiceLang } from '@/utils/invoiceDocument';

export function InvoiceLangSelect({ value, onChange }: { value: InvoiceLang; onChange: (lang: InvoiceLang) => void }) {
  return (
    <Select value={value} onValueChange={v => onChange(v === 'en' ? 'en' : 'de')}>
      <SelectTrigger className="h-8 w-28" aria-label="Language"><SelectValue /></SelectTrigger>
      <SelectContent>
        <SelectItem value="de">German</SelectItem>
        <SelectItem value="en">English</SelectItem>
      </SelectContent>
    </Select>
  );
}
