/**
 * Shown instead of the billing data when it could not be loaded — so an empty price list or
 * package list never stands for "not loaded".
 */
import { AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function BillingLoadFailed() {
  return (
    <div className="flex items-start gap-3 rounded-md border border-destructive/30 bg-destructive/5 p-4 max-w-xl">
      <AlertTriangle className="h-5 w-5 text-destructive shrink-0 mt-0.5" />
      <div className="space-y-2">
        <p className="text-sm font-medium">The billing data could not be loaded</p>
        <p className="text-sm text-muted-foreground">Nothing can be changed until it loads, so nothing is overwritten.</p>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>Reload</Button>
      </div>
    </div>
  );
}
