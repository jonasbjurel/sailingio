-- ============================================================================
-- RC SAILBOAT MULTI-USER FLEET, RACE & EVENTS — POSTGRESQL SCHEMA
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. USERS (Authentication & 6-Digit Email OTP Verification)
CREATE TABLE public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  is_verified BOOLEAN NOT NULL DEFAULT false,
  otp_hash TEXT,
  otp_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. PROFILES (Skipper Identity & Hometown)
CREATE TABLE public.profiles (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  username TEXT UNIQUE NOT NULL CHECK (char_length(username) >= 3),
  alias TEXT NOT NULL CHECK (char_length(alias) >= 2),
  hometown TEXT NOT NULL,
  home_lat DOUBLE PRECISION,
  home_lon DOUBLE PRECISION,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. BOATS (Multiple RC Sailboats per Skipper)
CREATE TABLE public.boats (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  boat_name TEXT NOT NULL,
  hull_color TEXT NOT NULL DEFAULT '#00E5FF',
  mdns_host TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. SAILING GROUPS / EVENTS (Governance, Schedule, Telemetry, Sim, One-Type, Match-Race & Audio)
CREATE TABLE public.sailing_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(name) >= 3),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 360),
  owner_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  visibility TEXT NOT NULL DEFAULT 'listed' CHECK (visibility IN ('listed', 'unlisted', 'private')),
  group_type TEXT NOT NULL DEFAULT 'casual' CHECK (group_type IN ('casual', 'match_race', 'school', 'sail_school')),
  mode TEXT NOT NULL DEFAULT 'real' CHECK (mode IN ('real', 'sim')),
  audio_mode TEXT NOT NULL DEFAULT 'ptt_only' CHECK (audio_mode IN ('off', 'ptt_only', 'open_duplex', 'instructor_broadcast')),
  location_name TEXT NOT NULL DEFAULT '',
  location_lat DOUBLE PRECISION,
  location_lon DOUBLE PRECISION,
  start_time TIMESTAMPTZ,
  duration_mins INTEGER NOT NULL DEFAULT 60,
  shared_telemetry JSONB NOT NULL DEFAULT '{
    "pos": true,
    "cog": true,
    "hdg": true,
    "sog": true,
    "stw": false,
    "tws": false,
    "aws": false,
    "twd": false,
    "awa": false,
    "heel": false,
    "sheet": false,
    "rudder": false
  }'::jsonb,
  waypoints JSONB NOT NULL DEFAULT '[]'::jsonb,
  sim_weather JSONB NOT NULL DEFAULT '{
    "wind_align": "fixed",
    "base_twd": 315,
    "twd_var_deg": 8,
    "twd_period_sec": 60,
    "base_tws": 8.0,
    "max_gust_tws": 11.0,
    "drift_speed": 0.3,
    "drift_heading": 90,
    "drift_var": 0.05
  }'::jsonb,
  one_design JSONB NOT NULL DEFAULT '{"enabled": false}'::jsonb,
  match_race_cfg JSONB NOT NULL DEFAULT '{
    "signup_deadline": null,
    "rrs_edition": "2025-2028",
    "umpire_mode": "auto",
    "umpire_username": "",
    "bracket": null
  }'::jsonb,
  sim_boat_locks JSONB NOT NULL DEFAULT '{
    "heel_rate": {"value": 3.2, "locked": false},
    "weather_helm_gain": {"value": 0.18, "locked": false},
    "leeway_factor": {"value": 8.0, "locked": false},
    "max_rudder_angle": {"value": 35, "locked": false}
  }'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. GROUP MEMBERS (Confirmed Roster & Owner/Admin Delegation)
CREATE TABLE public.group_members (
  group_id UUID NOT NULL REFERENCES public.sailing_groups(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  active_boat_id UUID REFERENCES public.boats(id) ON DELETE SET NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);

-- 6. GROUP INVITES & JOIN REQUESTS (Bi-Directional Consent)
CREATE TABLE public.group_invites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.sailing_groups(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  initiated_by UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('invite', 'request')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined')),
  message TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_unique_pending_invite
  ON public.group_invites (group_id, user_id)
  WHERE status = 'pending';

-- 7. GROUP EVENTS (Event Calendar per Sailing Group)
CREATE TABLE public.group_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES public.sailing_groups(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT 'casual' CHECK (event_type IN ('casual', 'match_race', 'sail_school')),
  start_time TIMESTAMPTZ NOT NULL,
  end_time TIMESTAMPTZ,
  location_name TEXT NOT NULL DEFAULT '',
  created_by UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. EVENT RSVPS (Member Attendance & Selected Boat)
CREATE TABLE public.event_rsvps (
  event_id UUID NOT NULL REFERENCES public.group_events(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  boat_id UUID REFERENCES public.boats(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'going' CHECK (status IN ('going', 'maybe', 'declined')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, user_id)
);

-- ============================================================================
-- TRIGGERS
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_on_group_created()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.group_members (group_id, user_id, role)
  VALUES (NEW.id, NEW.owner_id, 'owner');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_on_group_created
  AFTER INSERT ON public.sailing_groups
  FOR EACH ROW EXECUTE FUNCTION public.fn_on_group_created();

CREATE OR REPLACE FUNCTION public.fn_on_invite_accepted()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.status = 'accepted' AND OLD.status = 'pending' THEN
    INSERT INTO public.group_members (group_id, user_id, role)
    VALUES (NEW.group_id, NEW.user_id, 'member')
    ON CONFLICT (group_id, user_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_on_invite_accepted
  AFTER UPDATE ON public.group_invites
  FOR EACH ROW EXECUTE FUNCTION public.fn_on_invite_accepted();
