import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in environment');
}

/** Somebody is signed in in this tab (as far as the app knows) */
let signedIn = false;

/**
 * When the login has expired and can't be renewed right away (e.g. the laptop just woke up), the
 * Supabase client silently sends requests without a login. The database then answers "no rows"
 * instead of an error — the app took that as real, showed nothing, and the next save stored the
 * emptiness (most likely how the athletes' groups were lost in December 2026). Such a request now fails like
 * any other failed request: what is shown stays, and it is tried again later.
 */
const fetchAsSignedIn: typeof fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (signedIn && url.includes('/rest/v1/')
    && new Headers(init?.headers).get('Authorization') === `Bearer ${supabaseAnonKey}`) {
    return Promise.resolve(new Response(
      JSON.stringify({ code: 'login_not_ready', message: 'The login is being renewed — not sent without it', details: null, hint: null }),
      { status: 401, headers: { 'Content-Type': 'application/json' } },
    ));
  }
  return fetch(input, init);
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, { global: { fetch: fetchAsSignedIn } });

supabase.auth.onAuthStateChange((_event, session) => { signedIn = !!session; });
