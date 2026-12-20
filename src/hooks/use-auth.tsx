import { createContext, useContext } from "react";
import type { User } from "@supabase/supabase-js";

export interface AuthState {
  user: User | null;
  /** False until the saved session has been read in the browser. */
  ready: boolean;
}

export const AuthContext = createContext<AuthState>({ user: null, ready: false });

export function useAuth(): AuthState {
  return useContext(AuthContext);
}
