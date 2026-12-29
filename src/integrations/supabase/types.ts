export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.2";
  };
  public: {
    Tables: {
      admin_audit_log: {
        Row: {
          action: string;
          actor_id: string;
          created_at: string;
          detail: NonNullable<Json>;
          id: number;
          target: string;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_id: string;
          created_at?: string;
          detail?: NonNullable<Json>;
          id?: never;
          target?: string;
        };
        Update: {
          action?: string;
          actor_id?: string;
          created_at?: string;
          detail?: NonNullable<Json>;
          id?: never;
          target?: string;
        };
        Relationships: [];
      };
      app_settings: {
        Row: {
          commercial_terms_verified: boolean;
          id: boolean;
          image_generation_enabled: boolean;
          max_active_jobs_per_user: number;
          max_batch_size: number;
          max_jobs_per_minute: number;
          payments_mode: string;
          topapi_video_enabled: boolean;
          updated_at: string;
          updated_by: string | null;
          video_generation_enabled: boolean;
        };
        ComputedFields: never;
        Insert: {
          commercial_terms_verified?: boolean;
          id?: boolean;
          image_generation_enabled?: boolean;
          max_active_jobs_per_user?: number;
          max_batch_size?: number;
          max_jobs_per_minute?: number;
          payments_mode?: string;
          topapi_video_enabled?: boolean;
          updated_at?: string;
          updated_by?: string | null;
          video_generation_enabled?: boolean;
        };
        Update: {
          commercial_terms_verified?: boolean;
          id?: boolean;
          image_generation_enabled?: boolean;
          max_active_jobs_per_user?: number;
          max_batch_size?: number;
          max_jobs_per_minute?: number;
          payments_mode?: string;
          topapi_video_enabled?: boolean;
          updated_at?: string;
          updated_by?: string | null;
          video_generation_enabled?: boolean;
        };
        Relationships: [];
      };
      credit_ledger: {
        Row: {
          balance_after: number;
          created_at: string;
          delta: number;
          id: number;
          job_id: string | null;
          kind: string;
          mode: string;
          note: string;
          order_id: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          balance_after: number;
          created_at?: string;
          delta: number;
          id?: never;
          job_id?: string | null;
          kind: string;
          mode?: string;
          note?: string;
          order_id?: string | null;
          user_id: string;
        };
        Update: {
          balance_after?: number;
          created_at?: string;
          delta?: number;
          id?: never;
          job_id?: string | null;
          kind?: string;
          mode?: string;
          note?: string;
          order_id?: string | null;
          user_id?: string;
        };
        Relationships: [];
      };
      jobs: {
        Row: {
          aspect_ratio: string | null;
          attempts: number;
          batch_key: string;
          created_at: string;
          credits: number;
          dispatch_state: string;
          dispatched_at: string | null;
          error_code: string | null;
          error_message: string | null;
          finished_at: string | null;
          id: string;
          idempotency_key: string;
          kind: string;
          lease_expires_at: string | null;
          locked_by: string | null;
          model_key: string;
          model_label: string;
          next_run_at: string;
          poll_count: number;
          prompt: string;
          provider: string;
          provider_inputs: NonNullable<Json>;
          provider_job_id: string | null;
          provider_model: string | null;
          provider_quality: string | null;
          provider_service: string | null;
          result_bytes: number | null;
          result_mime: string | null;
          result_path: string | null;
          sandbox_id: string | null;
          status: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          aspect_ratio?: string | null;
          attempts?: number;
          batch_key: string;
          created_at?: string;
          credits: number;
          dispatch_state?: string;
          dispatched_at?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          finished_at?: string | null;
          id?: string;
          idempotency_key: string;
          kind: string;
          lease_expires_at?: string | null;
          locked_by?: string | null;
          model_key: string;
          model_label: string;
          next_run_at?: string;
          poll_count?: number;
          prompt: string;
          provider: string;
          provider_inputs?: NonNullable<Json>;
          provider_job_id?: string | null;
          provider_model?: string | null;
          provider_quality?: string | null;
          provider_service?: string | null;
          result_bytes?: number | null;
          result_mime?: string | null;
          result_path?: string | null;
          sandbox_id?: string | null;
          status?: string;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          aspect_ratio?: string | null;
          attempts?: number;
          batch_key?: string;
          created_at?: string;
          credits?: number;
          dispatch_state?: string;
          dispatched_at?: string | null;
          error_code?: string | null;
          error_message?: string | null;
          finished_at?: string | null;
          id?: string;
          idempotency_key?: string;
          kind?: string;
          lease_expires_at?: string | null;
          locked_by?: string | null;
          model_key?: string;
          model_label?: string;
          next_run_at?: string;
          poll_count?: number;
          prompt?: string;
          provider?: string;
          provider_inputs?: NonNullable<Json>;
          provider_job_id?: string | null;
          provider_model?: string | null;
          provider_quality?: string | null;
          provider_service?: string | null;
          result_bytes?: number | null;
          result_mime?: string | null;
          result_path?: string | null;
          sandbox_id?: string | null;
          status?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "jobs_model_key_fkey";
            columns: ["model_key"];
            isOneToOne: false;
            referencedRelation: "model_prices";
            referencedColumns: ["model_key"];
          },
          {
            foreignKeyName: "jobs_sandbox_id_fkey";
            columns: ["sandbox_id"];
            isOneToOne: false;
            referencedRelation: "sandboxes";
            referencedColumns: ["id"];
          },
        ];
      };
      model_prices: {
        Row: {
          active: boolean;
          blurb: string;
          credits: number;
          kind: string;
          label: string;
          model_key: string;
          provider: string;
          provider_model: string | null;
          provider_quality: string | null;
          provider_service: string | null;
          sort: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          blurb?: string;
          credits: number;
          kind: string;
          label: string;
          model_key: string;
          provider: string;
          provider_model?: string | null;
          provider_quality?: string | null;
          provider_service?: string | null;
          sort?: number;
        };
        Update: {
          active?: boolean;
          blurb?: string;
          credits?: number;
          kind?: string;
          label?: string;
          model_key?: string;
          provider?: string;
          provider_model?: string | null;
          provider_quality?: string | null;
          provider_service?: string | null;
          sort?: number;
        };
        Relationships: [];
      };
      payment_methods: {
        Row: {
          account_name: string;
          account_number: string;
          enabled: boolean;
          key: string;
          label: string;
          sort: number;
          updated_at: string;
          updated_by: string | null;
        };
        ComputedFields: never;
        Insert: {
          account_name?: string;
          account_number?: string;
          enabled?: boolean;
          key: string;
          label: string;
          sort?: number;
          updated_at?: string;
          updated_by?: string | null;
        };
        Update: {
          account_name?: string;
          account_number?: string;
          enabled?: boolean;
          key?: string;
          label?: string;
          sort?: number;
          updated_at?: string;
          updated_by?: string | null;
        };
        Relationships: [];
      };
      payment_orders: {
        Row: {
          amount_mmk: number;
          created_at: string;
          credits: number;
          currency: string;
          id: string;
          kind: string;
          method: string | null;
          mode: string;
          payer_reference: string;
          period_days: number | null;
          plan_id: string;
          plan_key: string;
          plan_name: string;
          price_minor: number;
          proof_bytes: number | null;
          proof_mime: string | null;
          proof_path: string | null;
          proof_synthetic: boolean;
          proof_uploaded_at: string | null;
          reference_normalized: string | null;
          review_note: string;
          reviewed_at: string | null;
          reviewed_by: string | null;
          status: string;
          user_email: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount_mmk?: number;
          created_at?: string;
          credits: number;
          currency?: string;
          id?: string;
          kind: string;
          method?: string | null;
          mode?: string;
          payer_reference?: string;
          period_days?: number | null;
          plan_id: string;
          plan_key: string;
          plan_name: string;
          price_minor?: number;
          proof_bytes?: number | null;
          proof_mime?: string | null;
          proof_path?: string | null;
          proof_synthetic?: boolean;
          proof_uploaded_at?: string | null;
          reference_normalized?: string | null;
          review_note?: string;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          status?: string;
          user_email?: string;
          user_id: string;
        };
        Update: {
          amount_mmk?: number;
          created_at?: string;
          credits?: number;
          currency?: string;
          id?: string;
          kind?: string;
          method?: string | null;
          mode?: string;
          payer_reference?: string;
          period_days?: number | null;
          plan_id?: string;
          plan_key?: string;
          plan_name?: string;
          price_minor?: number;
          proof_bytes?: number | null;
          proof_mime?: string | null;
          proof_path?: string | null;
          proof_synthetic?: boolean;
          proof_uploaded_at?: string | null;
          reference_normalized?: string | null;
          review_note?: string;
          reviewed_at?: string | null;
          reviewed_by?: string | null;
          status?: string;
          user_email?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "payment_orders_plan_id_fkey";
            columns: ["plan_id"];
            isOneToOne: false;
            referencedRelation: "plans";
            referencedColumns: ["id"];
          },
        ];
      };
      plans: {
        Row: {
          active: boolean;
          blurb: string;
          credits: number;
          currency: string;
          id: string;
          key: string;
          kind: string;
          name: string;
          period_days: number | null;
          price_minor: number;
          price_mmk: number;
          price_mmk_confirmed: boolean;
          sort: number;
        };
        ComputedFields: never;
        Insert: {
          active?: boolean;
          blurb?: string;
          credits: number;
          currency?: string;
          id?: string;
          key: string;
          kind: string;
          name: string;
          period_days?: number | null;
          price_minor: number;
          price_mmk?: number;
          price_mmk_confirmed?: boolean;
          sort?: number;
        };
        Update: {
          active?: boolean;
          blurb?: string;
          credits?: number;
          currency?: string;
          id?: string;
          key?: string;
          kind?: string;
          name?: string;
          period_days?: number | null;
          price_minor?: number;
          price_mmk?: number;
          price_mmk_confirmed?: boolean;
          sort?: number;
        };
        Relationships: [];
      };
      provider_credentials: {
        Row: {
          changed_at: string;
          changed_by: string;
          ciphertext: string;
          provider: string;
        };
        ComputedFields: never;
        Insert: {
          changed_at?: string;
          changed_by: string;
          ciphertext: string;
          provider: string;
        };
        Update: {
          changed_at?: string;
          changed_by?: string;
          ciphertext?: string;
          provider?: string;
        };
        Relationships: [];
      };
      sandbox_leases: {
        Row: {
          acquired_at: string;
          expires_at: string;
          id: string;
          job_id: string;
          released_at: string | null;
          sandbox_id: string;
        };
        ComputedFields: never;
        Insert: {
          acquired_at?: string;
          expires_at: string;
          id?: string;
          job_id: string;
          released_at?: string | null;
          sandbox_id: string;
        };
        Update: {
          acquired_at?: string;
          expires_at?: string;
          id?: string;
          job_id?: string;
          released_at?: string | null;
          sandbox_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "sandbox_leases_job_id_fkey";
            columns: ["job_id"];
            isOneToOne: true;
            referencedRelation: "jobs";
            referencedColumns: ["id"];
          },
          {
            foreignKeyName: "sandbox_leases_sandbox_id_fkey";
            columns: ["sandbox_id"];
            isOneToOne: false;
            referencedRelation: "sandboxes";
            referencedColumns: ["id"];
          },
        ];
      };
      sandboxes: {
        Row: {
          alias: string;
          consecutive_failures: number;
          created_at: string;
          daily_job_budget: number | null;
          env_key: string;
          health: string;
          id: string;
          last_error: string | null;
          last_heartbeat_at: string | null;
          last_ok_at: string | null;
          max_concurrency: number;
          models: NonNullable<Json>;
          notes: string;
          status: string;
        };
        ComputedFields: never;
        Insert: {
          alias: string;
          consecutive_failures?: number;
          created_at?: string;
          daily_job_budget?: number | null;
          env_key: string;
          health?: string;
          id?: string;
          last_error?: string | null;
          last_heartbeat_at?: string | null;
          last_ok_at?: string | null;
          max_concurrency?: number;
          models?: NonNullable<Json>;
          notes?: string;
          status?: string;
        };
        Update: {
          alias?: string;
          consecutive_failures?: number;
          created_at?: string;
          daily_job_budget?: number | null;
          env_key?: string;
          health?: string;
          id?: string;
          last_error?: string | null;
          last_heartbeat_at?: string | null;
          last_ok_at?: string | null;
          max_concurrency?: number;
          models?: NonNullable<Json>;
          notes?: string;
          status?: string;
        };
        Relationships: [];
      };
      saved_prompts: {
        Row: {
          created_at: string;
          id: string;
          kind: string;
          prompt: string;
          title: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          kind?: string;
          prompt: string;
          title: string;
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          kind?: string;
          prompt?: string;
          title?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      subscriptions: {
        Row: {
          created_at: string;
          credits_granted: number;
          id: string;
          mode: string;
          order_id: string;
          period_end: string;
          period_start: string;
          plan_key: string;
          plan_name: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          credits_granted: number;
          id?: string;
          mode?: string;
          order_id: string;
          period_end: string;
          period_start: string;
          plan_key: string;
          plan_name: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          credits_granted?: number;
          id?: string;
          mode?: string;
          order_id?: string;
          period_end?: string;
          period_start?: string;
          plan_key?: string;
          plan_name?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: "subscriptions_order_id_fkey";
            columns: ["order_id"];
            isOneToOne: true;
            referencedRelation: "payment_orders";
            referencedColumns: ["id"];
          },
        ];
      };
      user_roles: {
        Row: {
          created_at: string;
          id: string;
          role: Database["public"]["Enums"]["app_role"];
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          id?: string;
          role: Database["public"]["Enums"]["app_role"];
          user_id: string;
        };
        Update: {
          created_at?: string;
          id?: string;
          role?: Database["public"]["Enums"]["app_role"];
          user_id?: string;
        };
        Relationships: [];
      };
      video_inputs: {
        Row: {
          bytes: number;
          created_at: string;
          id: string;
          mime: string;
          path: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          bytes: number;
          created_at?: string;
          id?: string;
          mime: string;
          path: string;
          user_id: string;
        };
        Update: {
          bytes?: number;
          created_at?: string;
          id?: string;
          mime?: string;
          path?: string;
          user_id?: string;
        };
        Relationships: [];
      };
      wallets: {
        Row: {
          balance: number;
          test_balance: number;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          balance?: number;
          test_balance?: number;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          balance?: number;
          test_balance?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      acquire_sandbox: {
        Args: { _job: string; _lease_seconds: number; _model: string };
        Returns: {
          alias: string;
          env_key: string;
          sandbox_id: string;
        }[];
      };
      admin_stats: { Args: Record<PropertyKey, never>; Returns: Json };
      cancel_job: { Args: { _job: string; _user: string }; Returns: string };
      cancel_payment_order: {
        Args: { _order: string; _user: string };
        Returns: boolean;
      };
      claim_jobs: {
        Args: { _lease_seconds: number; _limit: number; _worker: string };
        Returns: {
          aspect_ratio: string | null;
          attempts: number;
          batch_key: string;
          created_at: string;
          credits: number;
          dispatch_state: string;
          dispatched_at: string | null;
          error_code: string | null;
          error_message: string | null;
          finished_at: string | null;
          id: string;
          idempotency_key: string;
          kind: string;
          lease_expires_at: string | null;
          locked_by: string | null;
          model_key: string;
          model_label: string;
          next_run_at: string;
          poll_count: number;
          prompt: string;
          provider: string;
          provider_inputs: NonNullable<Json>;
          provider_job_id: string | null;
          provider_model: string | null;
          provider_quality: string | null;
          provider_service: string | null;
          result_bytes: number | null;
          result_mime: string | null;
          result_path: string | null;
          sandbox_id: string | null;
          status: string;
          updated_at: string;
          user_id: string;
        }[];
        SetofOptions: {
          from: "*";
          to: "jobs";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      claim_own_jobs: {
        Args: {
          _lease_seconds: number;
          _limit: number;
          _user: string;
          _worker: string;
        };
        Returns: {
          aspect_ratio: string | null;
          attempts: number;
          batch_key: string;
          created_at: string;
          credits: number;
          dispatch_state: string;
          dispatched_at: string | null;
          error_code: string | null;
          error_message: string | null;
          finished_at: string | null;
          id: string;
          idempotency_key: string;
          kind: string;
          lease_expires_at: string | null;
          locked_by: string | null;
          model_key: string;
          model_label: string;
          next_run_at: string;
          poll_count: number;
          prompt: string;
          provider: string;
          provider_inputs: NonNullable<Json>;
          provider_job_id: string | null;
          provider_model: string | null;
          provider_quality: string | null;
          provider_service: string | null;
          result_bytes: number | null;
          result_mime: string | null;
          result_path: string | null;
          sandbox_id: string | null;
          status: string;
          updated_at: string;
          user_id: string;
        }[];
        SetofOptions: {
          from: "*";
          to: "jobs";
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      create_jobs: {
        Args: { _batch_key: string; _items: Json; _user: string };
        Returns: Json;
      };
      create_payment_order: {
        Args: {
          _email: string;
          _plan: string;
          _reference: string;
          _user: string;
        };
        Returns: Json;
      };
      create_transfer_order: {
        Args: { _email: string; _method: string; _plan: string; _user: string };
        Returns: Json;
      };
      delete_video_input: {
        Args: { _id: string; _user: string };
        Returns: Json;
      };
      finalize_job: {
        Args: {
          _error_code?: string;
          _error_message?: string;
          _job: string;
          _outcome: string;
          _result_bytes?: number;
          _result_mime?: string;
          _result_path?: string;
        };
        Returns: string;
      };
      has_role: {
        Args: {
          _role: Database["public"]["Enums"]["app_role"];
          _user_id: string;
        };
        Returns: boolean;
      };
      payments_live_blockers: {
        Args: Record<PropertyKey, never>;
        Returns: string[];
      };
      purge_video_inputs: { Args: { _limit: number }; Returns: string[] };
      recover_stale_jobs: { Args: Record<PropertyKey, never>; Returns: number };
      register_video_input: {
        Args: { _bytes: number; _mime: string; _path: string; _user: string };
        Returns: Json;
      };
      review_payment_order: {
        Args: {
          _admin: string;
          _approve: boolean;
          _note: string;
          _order: string;
        };
        Returns: Json;
      };
      save_payment_method: {
        Args: {
          _admin: string;
          _enabled: boolean;
          _key: string;
          _name: string;
          _number: string;
        };
        Returns: Json;
      };
      set_payments_mode: {
        Args: { _admin: string; _mode: string };
        Returns: Json;
      };
      submit_payment_proof: {
        Args: {
          _bytes: number;
          _mime: string;
          _order: string;
          _path: string;
          _reference: string;
          _synthetic: boolean;
          _user: string;
        };
        Returns: Json;
      };
      topapi_key_attempt: { Args: { _admin: string }; Returns: Json };
      topapi_key_read: { Args: Record<PropertyKey, never>; Returns: string };
      topapi_key_remove: {
        Args: { _admin: string; _allow_pending?: boolean };
        Returns: Json;
      };
      topapi_key_save: {
        Args: { _admin: string; _allow_pending?: boolean; _ciphertext: string };
        Returns: Json;
      };
      topapi_key_status: { Args: Record<PropertyKey, never>; Returns: Json };
      topapi_video_inputs_ok: { Args: { i: Json }; Returns: boolean };
      video_input_in_use: { Args: { _id: string }; Returns: boolean };
    };
    Enums: {
      app_role: "admin" | "user";
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema["CompositeTypes"] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals;
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      app_role: ["admin", "user"],
    },
  },
} as const;
