CREATE TABLE public.sparring_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_id uuid NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
 start_at timestamptz NOT NULL, end_at timestamptz NOT NULL, duration smallint NOT NULL CHECK(duration BETWEEN 30 AND 240 AND duration % 30 = 0),
 rating_min smallint CHECK(rating_min BETWEEN 0 AND 1500), rating_max smallint CHECK(rating_max BETWEEN 0 AND 1500),
 comment text NOT NULL DEFAULT '' CHECK(char_length(comment)<=280), status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','closed')),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(end_at=start_at+make_interval(mins=>duration)), CHECK(extract(epoch FROM start_at)::bigint % 1800 = 0),
 CHECK(rating_min IS NULL OR rating_max IS NULL OR rating_min<=rating_max)
);
CREATE UNIQUE INDEX sparring_request_unique_active ON public.sparring_requests(player_id,start_at,duration) WHERE status='active';
CREATE INDEX sparring_requests_time ON public.sparring_requests(start_at) WHERE status='active';
CREATE TABLE public.sparring_conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), player_a uuid NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
 player_b uuid NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
 request_id uuid REFERENCES public.sparring_requests(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(player_a,player_b),CHECK(player_a<player_b)
);
CREATE INDEX sparring_conversations_b ON public.sparring_conversations(player_b,updated_at DESC);
CREATE TABLE public.sparring_messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id uuid NOT NULL REFERENCES public.sparring_conversations(id) ON DELETE CASCADE,
 sender_id uuid NOT NULL REFERENCES public.players(id) ON DELETE CASCADE,
 body text NOT NULL CHECK(char_length(btrim(body)) BETWEEN 1 AND 2000),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sparring_messages_thread ON public.sparring_messages(conversation_id,created_at DESC,id DESC);
CREATE FUNCTION public.sparring_touch_request() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN NEW.created_at:=OLD.created_at;NEW.updated_at:=now();RETURN NEW;END;$$;
CREATE TRIGGER sparring_touch BEFORE UPDATE ON public.sparring_requests FOR EACH ROW EXECUTE FUNCTION public.sparring_touch_request();
CREATE FUNCTION public.sparring_guard_message() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.sparring_conversations WHERE id=NEW.conversation_id AND NEW.sender_id IN (player_a,player_b)) THEN
  RAISE EXCEPTION 'Sender is not a conversation participant' USING ERRCODE='23514';
 END IF;
 NEW.created_at:=now();UPDATE public.sparring_conversations SET updated_at=now() WHERE id=NEW.conversation_id;RETURN NEW;
END;$$;
CREATE TRIGGER sparring_guard BEFORE INSERT ON public.sparring_messages FOR EACH ROW EXECUTE FUNCTION public.sparring_guard_message();
ALTER TABLE public.sparring_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sparring_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sparring_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sparring_requests,public.sparring_conversations,public.sparring_messages FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.sparring_requests,public.sparring_conversations,public.sparring_messages TO service_role;
REVOKE ALL ON FUNCTION public.sparring_touch_request(),public.sparring_guard_message() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sparring_touch_request(),public.sparring_guard_message() TO service_role;
