/* bolo-recorder: records a screen or window, a webcam in the corner, the microphone and the computer's sound,
 * with OBS's engine (libobs). Bolo starts it and talks to it in JSON lines: commands on stdin, events on stdout,
 * the log on stderr. It is a separate program so that a graphics driver crash cannot take Bolo, or the separately
 * saved sound tracks, down with it. If Bolo goes away (stdin closes) it finishes the file and exits.
 *
 * Commands  {"cmd": "open", ...}       choose what to record (see open_source); the system may show its own picker
 *           {"cmd": "record", "path"}  start writing (container from the extension: mp4, mov, mkv)
 *           {"cmd": "pause"} {"cmd": "resume"} {"cmd": "stop"} {"cmd": "close"} {"cmd": "quit"}
 *           {"cmd": "camera", ...}     add, move or remove the webcam, also while recording
 *           {"cmd": "audio"}           the default microphone or speakers changed: use the new ones
 *           {"cmd": "preview", "on", "width", "fps"}   small JPEG pictures of what is recorded
 *           {"cmd": "recommend", ...}  measure this computer and suggest settings
 * Events    hello, source (ready | waiting | cancelled | lost), started, stats, stopped, preview, recommended, error
 *
 * GPL-3.0-or-later (libobs is GPL-2.0-or-later).
 */
#include <obs.h>
#include <obs-nix-platform.h>
#include <graphics/vec2.h>
#include <graphics/vec4.h>
#include <util/platform.h>
#include <util/threading.h>
#include <util/dstr.h>

#include <X11/Xlib.h>
#include <glib.h>
#include <wayland-client.h>
#include <libavcodec/avcodec.h>
#include <libavutil/imgutils.h>
#include <libswscale/swscale.h>

#include <fcntl.h>
#include <linux/videodev2.h>
#include <sys/ioctl.h>
#include <math.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define SCENE_NAME "bolo"
#define DISK_STOP (500ULL << 20) /* finish the file while there is still room to write its index */
#define TRACKS 3

/* ---------------------------------------------------------------- events */

static pthread_mutex_t out_lock = PTHREAD_MUTEX_INITIALIZER;
static FILE *events; /* the real stdout; fd 1 itself goes to stderr, so a chatty driver can't break the protocol */
static int wake[2];

static obs_data_t *ev_new(const char *name)
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "ev", name);
	return d;
}

static void ev_send(obs_data_t *d)
{
	pthread_mutex_lock(&out_lock);
	fputs(obs_data_get_json(d), events);
	fputc('\n', events);
	fflush(events);
	pthread_mutex_unlock(&out_lock);
	obs_data_release(d);
}

static void ev_error(const char *fmt, ...)
{
	char msg[1024];
	va_list a;
	va_start(a, fmt);
	vsnprintf(msg, sizeof(msg), fmt, a);
	va_end(a);
	obs_data_t *d = ev_new("error");
	obs_data_set_string(d, "message", msg);
	ev_send(d);
}

static void ev_source(const char *state)
{
	obs_data_t *d = ev_new("source");
	obs_data_set_string(d, "state", state);
	ev_send(d);
}

/* ---------------------------------------------------------------- state (main thread, unless noted) */

enum want { WANT_NOTHING, WANT_SOURCE };

static struct {
	obs_scene_t *scene;
	obs_source_t *screen, *camera, *mic, *speaker;
	obs_sceneitem_t *screen_item, *camera_item;
	obs_data_t *cfg; /* the last "open" */
	enum want want;
	bool ready;
	uint32_t src_w, src_h;
	uint64_t t_open;

	obs_output_t *output;
	obs_encoder_t *venc, *aenc[TRACKS];
	bool recording, paused, stopping;
	const char *stop_reason, *family; /* the encoder in use: "nvenc", "vaapi", "x264" */
	uint64_t t_start, t_pause, paused_ns, t_stop;
	uint32_t base_total, base_lagged, base_enc_total, base_skipped;
	os_inhibit_t *inhibit;
	struct dstr path;
} S;

/* set by OBS's threads, read by the main loop */
static volatile bool f_cancelled, f_lost, f_stopped;
static volatile long stop_code;
static volatile sig_atomic_t f_term;

static void wake_main(void)
{
	if (write(wake[1], "x", 1) < 0) {}
}

/* The screen-sharing plugin reports a refused picker or a closed window only in the log. */
static void on_log(int level, const char *fmt, va_list args, void *param)
{
	UNUSED_PARAMETER(param);
	char msg[4096];
	vsnprintf(msg, sizeof(msg), fmt, args);
	if (level <= LOG_INFO) fprintf(stderr, "%s%s\n", level <= LOG_WARNING ? "! " : "", msg);
	if (strncmp(msg, "[pipewire]", 10) != 0) return;
	if (strstr(msg, "denied or cancelled") || strstr(msg, "Error selecting screencast") || strstr(msg, "Error creating screencast")) {
		f_cancelled = true;
		wake_main();
	} else if (strstr(msg, "state: \"unconnected\"") || strstr(msg, "state: \"error\"")) {
		f_lost = true;
		wake_main();
	}
}

static void on_signal(int s)
{
	UNUSED_PARAMETER(s);
	f_term = 1;
	wake_main();
}

/* ---------------------------------------------------------------- test picture: benchmark and self-test
 * Text-like detail that scrolls, and once a second a white flash together with a beep. */

struct test_src {
	obs_source_t *source;
	pthread_t thread;
	volatile bool stop;
	int fps;
	bool beep;
};

#define TW 1920
#define TH 1080

static void *test_thread(void *p)
{
	struct test_src *t = p;
	uint32_t *px = bmalloc(TW * TH * 2 * 4);
	uint32_t seed = 1;
	for (int y = 0; y < TH * 2; y++)
		for (int x = 0; x < TW; x++) {
			if (x % 8 == 0) seed = seed * 1103515245 + 12345;
			bool ink = (y / 2) % 12 < 8 && ((seed >> (16 + (x + y) % 8)) & 1) && x % 400 > 40;
			px[y * TW + x] = ink ? 0xff202020 : 0xff000000 | (0xf0 - (x / 16)) << 16 | 0xe8 << 8 | (0xc0 + y / 48);
		}
	uint32_t *white = bmalloc(TW * TH * 4);
	memset(white, 0xff, TW * TH * 4);
	uint64_t t0 = os_gettime_ns(), n = 0;
	float tone[1024];
	uint64_t audio_pos = 0;
	while (!t->stop) {
		uint64_t ts = t0 + n * 1000000000ULL / t->fps;
		os_sleepto_ns(ts);
		bool flash = t->beep && n % t->fps < 3;
		struct obs_source_frame f = {0};
		f.width = TW;
		f.height = TH;
		f.format = VIDEO_FORMAT_BGRX;
		f.linesize[0] = TW * 4;
		f.data[0] = flash ? (uint8_t *)white : (uint8_t *)(px + (n * 3 % TH) * TW);
		f.timestamp = ts;
		obs_source_output_video(t->source, &f);
		uint64_t until = (n + 1) * 48000 / t->fps;
		while (t->beep && audio_pos + 1024 <= until + 1024) {
			for (int i = 0; i < 1024; i++) {
				uint64_t s = audio_pos + i;
				tone[i] = s % 48000 < 4800 ? 0.5f * sinf(2 * M_PI * 1000 * (float)(s % 48000) / 48000) : 0;
			}
			struct obs_source_audio a = {0};
			a.data[0] = (uint8_t *)tone;
			a.frames = 1024;
			a.speakers = SPEAKERS_MONO;
			a.format = AUDIO_FORMAT_FLOAT;
			a.samples_per_sec = 48000;
			a.timestamp = t0 + audio_pos * 1000000000ULL / 48000;
			obs_source_output_audio(t->source, &a);
			audio_pos += 1024;
		}
		n++;
	}
	bfree(px);
	bfree(white);
	return NULL;
}

static const char *test_name(void *d)
{
	UNUSED_PARAMETER(d);
	return "Test picture";
}

static void *test_create(obs_data_t *s, obs_source_t *src)
{
	struct test_src *t = bzalloc(sizeof(*t));
	t->source = src;
	t->fps = (int)obs_data_get_int(s, "fps");
	if (t->fps <= 0) t->fps = 30;
	t->beep = obs_data_get_bool(s, "beep");
	pthread_create(&t->thread, NULL, test_thread, t);
	return t;
}

static void test_destroy(void *d)
{
	struct test_src *t = d;
	t->stop = true;
	pthread_join(t->thread, NULL);
	bfree(t);
}

static struct obs_source_info test_info = {
	.id = "bolo_test",
	.type = OBS_SOURCE_TYPE_INPUT,
	.output_flags = OBS_SOURCE_ASYNC_VIDEO | OBS_SOURCE_AUDIO | OBS_SOURCE_DO_NOT_DUPLICATE,
	.get_name = test_name,
	.create = test_create,
	.destroy = test_destroy,
};

/* ---------------------------------------------------------------- picture size, frame rate */

static const char *cfg_str(obs_data_t *c, const char *k, const char *def)
{
	const char *v = c ? obs_data_get_string(c, k) : "";
	return v && *v ? v : def;
}

static long long cfg_int(obs_data_t *c, const char *k, long long def)
{
	return c && obs_data_has_user_value(c, k) ? obs_data_get_int(c, k) : def;
}

static bool set_video(uint32_t w, uint32_t h, int fps, int max_h, const char *codec)
{
	w &= ~1u;
	h &= ~1u;
	uint32_t ow = w, oh = h;
	/* H.264 encoders stop at 4096 pixels */
	uint32_t max_w = strcmp(codec, "h264") == 0 ? 4096 : 8192;
	if (max_h > 0 && oh > (uint32_t)max_h) {
		ow = (uint32_t)((uint64_t)ow * max_h / oh);
		oh = max_h;
	}
	if (ow > max_w) {
		oh = (uint32_t)((uint64_t)oh * max_w / ow);
		ow = max_w;
	}
	struct obs_video_info v = {0};
	v.graphics_module = "libobs-opengl";
	v.fps_num = fps;
	v.fps_den = 1;
	v.base_width = w;
	v.base_height = h;
	v.output_width = ow & ~1u;
	v.output_height = oh & ~1u;
	v.output_format = VIDEO_FORMAT_NV12;
	v.colorspace = VIDEO_CS_709;
	v.range = VIDEO_RANGE_PARTIAL;
	v.gpu_conversion = true;
	v.scale_type = OBS_SCALE_LANCZOS;
	int r = obs_reset_video(&v);
	if (r != OBS_VIDEO_SUCCESS) blog(LOG_ERROR, "obs_reset_video failed: %d (%ux%u)", r, w, h);
	return r == OBS_VIDEO_SUCCESS;
}

/* ---------------------------------------------------------------- encoders */

struct enc {
	const char *family, *codec, *id, *label;
};

/* best first within a codec */
static const struct enc ENCODERS[] = {
	{"nvenc", "h264", "obs_nvenc_h264_tex", "NVIDIA"},     {"vaapi", "h264", "ffmpeg_vaapi_tex", "AMD / Intel"},
	{"x264", "h264", "obs_x264", "Processor (x264)"},      {"nvenc", "hevc", "obs_nvenc_hevc_tex", "NVIDIA"},
	{"vaapi", "hevc", "hevc_ffmpeg_vaapi_tex", "AMD / Intel"}, {"nvenc", "av1", "obs_nvenc_av1_tex", "NVIDIA"},
	{"vaapi", "av1", "av1_ffmpeg_vaapi_tex", "AMD / Intel"},
};
#define N_ENC (sizeof(ENCODERS) / sizeof(ENCODERS[0]))

static bool enc_exists(const char *id)
{
	const char *t;
	for (size_t i = 0; obs_enum_encoder_types(i, &t); i++)
		if (strcmp(t, id) == 0) return true;
	return false;
}

/* quality: small | high | best. The number is each encoder's own constant-quality scale (lower = better). */
static int quality_level(const char *family, const char *quality)
{
	int q = strcmp(quality, "small") == 0 ? 0 : strcmp(quality, "best") == 0 ? 2 : 1;
	static const int nv[] = {28, 23, 16}, va[] = {28, 23, 17}, x[] = {26, 21, 15};
	return strcmp(family, "nvenc") == 0 ? nv[q] : strcmp(family, "vaapi") == 0 ? va[q] : x[q];
}

static obs_data_t *enc_settings(const struct enc *e, obs_data_t *c)
{
	obs_data_t *s = obs_data_create();
	long long kbps = cfg_int(c, "bitrate", 0), level = cfg_int(c, "level", 0);
	const char *preset = cfg_str(c, "preset", "");
	if (level <= 0) level = quality_level(e->family, cfg_str(c, "quality", "high"));
	obs_data_set_int(s, "keyint_sec", cfg_int(c, "keyint", 2));
	if (kbps > 0) {
		obs_data_set_int(s, "bitrate", kbps);
		obs_data_set_int(s, "max_bitrate", kbps * 3 / 2);
		obs_data_set_int(s, "maxrate", kbps * 3 / 2);
	}
	if (strcmp(e->family, "nvenc") == 0) {
		obs_data_set_string(s, "rate_control", kbps > 0 ? "VBR" : "CQP");
		obs_data_set_int(s, "cqp", level);
		obs_data_set_string(s, "preset", *preset ? preset : "p5");
		/* screen recordings are mostly still: these two only cost GPU time here */
		obs_data_set_bool(s, "lookahead", false);
		obs_data_set_string(s, "multipass", "disabled");
	} else if (strcmp(e->family, "vaapi") == 0) {
		obs_data_set_string(s, "rate_control", kbps > 0 ? "VBR" : "CQP");
		obs_data_set_int(s, "qp", level);
	} else {
		obs_data_set_string(s, "rate_control", kbps > 0 ? "VBR" : "CRF");
		obs_data_set_int(s, "crf", level);
		obs_data_set_string(s, "preset", *preset ? preset : "veryfast");
		obs_data_set_string(s, "profile", "high");
	}
	return s;
}

static obs_encoder_t *make_venc(const struct enc *e, obs_data_t *cfg)
{
	obs_data_t *s = enc_settings(e, cfg);
	obs_encoder_t *v = obs_video_encoder_create(e->id, "video", s, NULL);
	obs_data_release(s);
	if (v) obs_encoder_set_video(v, obs_get_video());
	return v;
}

static bool make_aencs(int kbps, int tracks)
{
	static const char *names[TRACKS] = {"Everything", "You", "Others"};
	for (int i = 0; i < tracks; i++) {
		obs_data_t *s = obs_data_create();
		obs_data_set_int(s, "bitrate", kbps);
		S.aenc[i] = obs_audio_encoder_create("ffmpeg_aac", names[i], s, i, NULL);
		obs_data_release(s);
		if (!S.aenc[i]) return false;
		obs_encoder_set_audio(S.aenc[i], obs_get_audio());
	}
	return true;
}

/* ---------------------------------------------------------------- what is recorded */

static void place_camera(void)
{
	if (!S.camera_item) return;
	struct obs_video_info v;
	if (!obs_get_video_info(&v)) return;
	obs_data_t *c = obs_data_get_obj(S.cfg, "camera");
	const char *corner = cfg_str(c, "corner", "br");
	float pct = (float)cfg_int(c, "size", 20);
	pct = pct < 5 ? 5 : pct > 60 ? 60 : pct;
	float w = v.base_width * pct / 100, margin = v.base_width * 0.015f;
	bool top = corner[0] == 't', left = corner[1] == 'l';
	struct vec2 bounds = {.x = w, .y = w}, pos;
	pos.x = left ? margin : v.base_width - margin;
	pos.y = top ? margin : v.base_height - margin;
	uint32_t align = (left ? OBS_ALIGN_LEFT : OBS_ALIGN_RIGHT) | (top ? OBS_ALIGN_TOP : OBS_ALIGN_BOTTOM);
	obs_sceneitem_set_alignment(S.camera_item, align);
	obs_sceneitem_set_bounds_type(S.camera_item, OBS_BOUNDS_SCALE_INNER);
	obs_sceneitem_set_bounds_alignment(S.camera_item, align);
	obs_sceneitem_set_bounds(S.camera_item, &bounds);
	obs_sceneitem_set_pos(S.camera_item, &pos);
	obs_sceneitem_set_order(S.camera_item, OBS_ORDER_MOVE_TOP);
	obs_data_release(c);
}

static void remove_source(obs_source_t **src, obs_sceneitem_t **item)
{
	if (item && *item) obs_sceneitem_remove(*item);
	if (item) *item = NULL;
	if (*src) obs_source_release(*src);
	*src = NULL;
}

/* {"device": "/dev/video0", "corner": "br", "size": 20}; no device = no webcam */
static void set_camera(obs_data_t *c)
{
	const char *dev = cfg_str(c, "device", "");
	obs_data_t *old = S.camera ? obs_source_get_settings(S.camera) : NULL;
	bool same = old && strcmp(cfg_str(old, "device_id", ""), dev) == 0;
	obs_data_release(old);
	if (!same) {
		remove_source(&S.camera, &S.camera_item);
		if (*dev) {
			obs_data_t *s = obs_data_create();
			obs_data_set_string(s, "device_id", dev);
			obs_data_set_bool(s, "buffering", false);
			obs_data_set_bool(s, "auto_reset", true);
			S.camera = obs_source_create(strcmp(dev, "test") == 0 ? "bolo_test" : "v4l2_input", "camera", s, NULL);
			obs_data_release(s);
			if (S.camera) S.camera_item = obs_scene_add(S.scene, S.camera);
			else ev_error("Could not open the webcam");
		}
	}
	obs_data_set_obj(S.cfg, "camera", c);
	place_camera();
}

static obs_source_t *audio_source(const char *id, const char *name, const char *device, uint32_t mixers, int channel)
{
	if (strcmp(device, "off") == 0) return NULL;
	obs_data_t *s = obs_data_create();
	obs_data_set_string(s, "device_id", device);
	obs_source_t *a = obs_source_create(id, name, s, NULL);
	obs_data_release(s);
	if (!a) return NULL;
	obs_source_set_audio_mixers(a, mixers);
	obs_set_output_source(channel, a);
	return a;
}

static void reopen_audio(void)
{
	obs_source_t *a[] = {S.mic, S.speaker};
	for (int i = 0; i < 2; i++) {
		if (!a[i]) continue;
		obs_data_t *s = obs_source_get_settings(a[i]);
		obs_source_update(a[i], s); /* "default" is looked up again */
		obs_data_release(s);
	}
}

static void close_source(void)
{
	S.want = WANT_NOTHING;
	S.ready = false;
	for (int i = 1; i <= 2; i++) obs_set_output_source(i, NULL);
	remove_source(&S.mic, NULL);
	remove_source(&S.speaker, NULL);
	remove_source(&S.camera, &S.camera_item);
	remove_source(&S.screen, &S.screen_item);
}

/* {"cmd": "open", "source": "screen" | "window" | "test", "token": <from the last "ready">, "x11": <X11 window or
 *  screen number>, "cursor", "fps", "height", "codec", "encoder", "quality", ..., "mic", "speaker", "camera"} */
static void open_source(obs_data_t *c)
{
	if (S.recording) {
		ev_error("Stop the recording first");
		return;
	}
	close_source();
	obs_data_release(S.cfg);
	S.cfg = c;
	obs_data_addref(c);
	const char *kind = cfg_str(c, "source", "screen"), *x11 = cfg_str(c, "x11", ""), *id;
	bool window = strcmp(kind, "window") == 0, cursor = !obs_data_has_user_value(c, "cursor") || obs_data_get_bool(c, "cursor");
	obs_data_t *s = obs_data_create();
	if (strcmp(kind, "test") == 0) {
		id = "bolo_test";
		obs_data_set_bool(s, "beep", true);
		obs_data_set_int(s, "fps", cfg_int(c, "fps", 30));
	} else if (obs_get_nix_platform() == OBS_NIX_PLATFORM_WAYLAND) {
		id = window ? "pipewire-window-capture-source" : "pipewire-desktop-capture-source";
		obs_data_set_string(s, "RestoreToken", cfg_str(c, "token", ""));
		obs_data_set_bool(s, "ShowCursor", cursor);
	} else if (window) {
		id = "xcomposite_input";
		obs_data_set_string(s, "capture_window", x11);
		obs_data_set_bool(s, "show_cursor", cursor);
	} else {
		id = "xshm_input_v2";
		obs_data_set_int(s, "screen", atoi(x11));
		obs_data_set_bool(s, "show_cursor", cursor);
	}
	f_cancelled = f_lost = false;
	S.screen = obs_source_create(id, "screen", s, NULL);
	obs_data_release(s);
	if (!S.screen || !obs_source_get_display_name(id)) {
		remove_source(&S.screen, NULL);
		ev_error("This desktop does not offer screen recording (%s)", id);
		ev_source("cancelled");
		return;
	}
	S.screen_item = obs_scene_add(S.scene, S.screen);
	if (strcmp(kind, "test") == 0) obs_source_set_audio_mixers(S.screen, 1 | 2 | 4);
	S.want = WANT_SOURCE;
	S.t_open = os_gettime_ns();
	S.src_w = S.src_h = 0;
	ev_source("waiting");
}

/* The picture has arrived: size the video after it, add the sound and the webcam. */
static void source_ready(uint32_t w, uint32_t h)
{
	S.src_w = w;
	S.src_h = h;
	if (!set_video(w, h, (int)cfg_int(S.cfg, "fps", 30), (int)cfg_int(S.cfg, "height", 0), cfg_str(S.cfg, "codec", "h264"))) {
		ev_error("The graphics driver refused a %ux%u picture", w, h);
		return;
	}
	/* a window that is resized later is fitted into the picture instead of changing it */
	struct obs_video_info v;
	obs_get_video_info(&v);
	struct vec2 full = {.x = (float)v.base_width, .y = (float)v.base_height}, zero = {0};
	obs_sceneitem_set_pos(S.screen_item, &zero);
	obs_sceneitem_set_bounds_type(S.screen_item, OBS_BOUNDS_SCALE_INNER);
	obs_sceneitem_set_bounds(S.screen_item, &full);
	if (!S.ready) {
		S.mic = audio_source("pulse_input_capture", "mic", cfg_str(S.cfg, "mic", "default"), 1 | 2, 1);
		S.speaker = audio_source("pulse_output_capture", "speaker", cfg_str(S.cfg, "speaker", "default"), 1 | 4, 2);
		obs_data_t *cam = obs_data_get_obj(S.cfg, "camera");
		if (cam) set_camera(cam);
		obs_data_release(cam);
	}
	place_camera();
	S.ready = true;
	obs_source_save(S.screen);
	obs_data_t *s = obs_source_get_settings(S.screen), *d = ev_new("source");
	obs_data_set_string(d, "state", "ready");
	obs_data_set_int(d, "width", w);
	obs_data_set_int(d, "height", h);
	obs_data_set_int(d, "out_width", v.output_width);
	obs_data_set_int(d, "out_height", v.output_height);
	obs_data_set_string(d, "token", obs_data_get_string(s, "RestoreToken"));
	obs_data_release(s);
	ev_send(d);
}

/* ---------------------------------------------------------------- recording */

static void on_output_stop(void *p, calldata_t *cd)
{
	UNUSED_PARAMETER(p);
	os_atomic_set_long(&stop_code, (long)calldata_int(cd, "code"));
	f_stopped = true;
	wake_main();
}

static void release_output(void)
{
	if (S.output) {
		signal_handler_disconnect(obs_output_get_signal_handler(S.output), "stop", on_output_stop, NULL);
		obs_output_release(S.output);
	}
	S.output = NULL;
	obs_encoder_release(S.venc);
	S.venc = NULL;
	for (int i = 0; i < TRACKS; i++) {
		obs_encoder_release(S.aenc[i]);
		S.aenc[i] = NULL;
	}
}

static volatile bool released;
static void *release_thread(void *p)
{
	UNUSED_PARAMETER(p);
	release_output();
	released = true;
	return NULL;
}

/* After an encoder failed, libobs can wait for its own encoder thread for ever. false: it does. */
static bool release_in_time(int ms)
{
	pthread_t t;
	released = false;
	if (pthread_create(&t, NULL, release_thread, NULL) != 0) return false;
	pthread_detach(t);
	for (; ms > 0 && !released; ms -= 20) os_sleep_ms(20);
	return released;
}

static uint32_t enc_total(void) { return video_output_get_total_frames(obs_get_video()); }
static uint32_t enc_skipped(void) { return video_output_get_skipped_frames(obs_get_video()); }

/* Start an output with the given encoder. Returns NULL, or why it did not start (static or bfree-less string). */
static const char *start_output(const struct enc *e, obs_data_t *cfg, const char *path, bool dry)
{
	static char why[512];
	const char *ext = path ? strrchr(path, '.') : NULL;
	bool mkv = ext && strcmp(ext, ".mkv") == 0;
	const char *id = dry ? "null_output" : mkv ? "ffmpeg_muxer" : ext && strcmp(ext, ".mov") == 0 ? "mov_output" : "mp4_output";
	int tracks = dry ? 1 : TRACKS;
	obs_data_t *s = obs_data_create();
	if (path) obs_data_set_string(s, "path", path);
	S.output = obs_output_create(id, "recording", s, NULL);
	obs_data_release(s);
	S.venc = make_venc(e, cfg);
	if (!S.output || !S.venc || !make_aencs((int)cfg_int(cfg, "audio_kbps", 192), tracks)) {
		release_output();
		return "the encoder is not available";
	}
	obs_output_set_video_encoder(S.output, S.venc);
	for (int i = 0; i < tracks; i++) obs_output_set_audio_encoder(S.output, S.aenc[i], i);
	f_stopped = false;
	signal_handler_connect(obs_output_get_signal_handler(S.output), "stop", on_output_stop, NULL);
	if (obs_output_start(S.output)) return NULL;
	const char *err = obs_output_get_last_error(S.output);
	snprintf(why, sizeof(why), "%s", err && *err ? err : "it could not be started");
	release_output();
	return why;
}

static uint64_t elapsed_ns(void)
{
	uint64_t now = S.paused ? S.t_pause : os_gettime_ns();
	return now - S.t_start - S.paused_ns;
}

static uint64_t disk_free(void)
{
	char *dir = bstrdup(S.path.array);
	char *slash = strrchr(dir, '/');
	if (slash) *slash = 0;
	uint64_t n = os_get_free_disk_space(dir);
	bfree(dir);
	return n;
}

static void record(const char *path)
{
	if (S.recording) return;
	if (!S.ready) {
		ev_error("Choose what to record first");
		return;
	}
	dstr_copy(&S.path, path);
	if (disk_free() < DISK_STOP * 2) {
		ev_error("Less than 1 GB is free where recordings are saved");
		return;
	}
	const char *family = cfg_str(S.cfg, "encoder", "auto"), *codec = cfg_str(S.cfg, "codec", "h264");
	const struct enc *used = NULL;
	struct dstr tried = {0};
	/* the chosen encoder first, then the others for this codec, then H.264, which always has the processor */
	for (int pass = 0; pass < 3 && !used; pass++) {
		for (size_t i = 0; i < N_ENC && !used; i++) {
			const struct enc *e = &ENCODERS[i];
			bool chosen = strcmp(e->family, family) == 0 || strcmp(family, "auto") == 0, same = strcmp(e->codec, codec) == 0;
			if (!(pass == 0 ? same && chosen : pass == 1 ? same && !chosen : !same && strcmp(e->codec, "h264") == 0)) continue;
			if (!enc_exists(e->id)) continue;
			if (strstr(cfg_str(S.cfg, "skip", ""), e->family)) { /* failed before, see finished() */
				if (chosen) dstr_catf(&tried, "%s%s: it failed", tried.len ? "; " : "", e->label);
				continue;
			}
			const char *why = start_output(e, S.cfg, path, false);
			if (!why) used = e;
			else dstr_catf(&tried, "%s%s: %s", tried.len ? "; " : "", e->label, why);
		}
	}
	if (!used) {
		ev_error("The recording could not start. %s", tried.len ? tried.array : "No video encoder was found.");
		dstr_free(&tried);
		return;
	}
	S.recording = true;
	S.paused = S.stopping = false;
	S.stop_reason = "";
	S.family = used->family;
	S.t_start = os_gettime_ns();
	S.paused_ns = 0;
	S.base_total = obs_get_total_frames();
	S.base_lagged = obs_get_lagged_frames();
	S.base_enc_total = enc_total();
	S.base_skipped = enc_skipped();
	if (!S.inhibit) S.inhibit = os_inhibit_sleep_create("Bolo is recording");
	os_inhibit_sleep_set_active(S.inhibit, true);
	obs_data_t *d = ev_new("started");
	obs_data_set_string(d, "path", path);
	obs_data_set_string(d, "encoder", used->family);
	obs_data_set_string(d, "encoder_label", used->label);
	obs_data_set_string(d, "codec", used->codec);
	if (tried.len) obs_data_set_string(d, "fallback", tried.array);
	ev_send(d);
	dstr_free(&tried);
}

static void set_pause(bool on)
{
	if (!S.recording || S.stopping || on == S.paused || !obs_output_pause(S.output, on)) return;
	if (on) S.t_pause = os_gettime_ns();
	else S.paused_ns += os_gettime_ns() - S.t_pause;
	S.paused = on;
	ev_send(ev_new(on ? "paused" : "resumed"));
}

static void stop(const char *reason)
{
	if (!S.recording || S.stopping) return;
	if (S.paused) set_pause(false);
	S.stopping = true;
	S.stop_reason = reason;
	S.t_stop = os_gettime_ns();
	obs_output_stop(S.output);
}

static void stats(obs_data_t *d)
{
	uint32_t total = obs_get_total_frames() - S.base_total;
	obs_data_set_double(d, "elapsed", (double)elapsed_ns() / 1e9);
	obs_data_set_int(d, "bytes", (long long)obs_output_get_total_bytes(S.output));
	obs_data_set_int(d, "disk_free", (long long)disk_free());
	obs_data_set_int(d, "frames", total);
	obs_data_set_int(d, "lagged", obs_get_lagged_frames() - S.base_lagged);
	obs_data_set_int(d, "skipped", enc_skipped() - S.base_skipped);
}

static void finished(void)
{
	static const struct {
		int code;
		const char *text;
	} ERR[] = {{OBS_OUTPUT_BAD_PATH, "The file could not be written"},
		   {OBS_OUTPUT_NO_SPACE, "The disk is full"},
		   {OBS_OUTPUT_ENCODE_ERROR, "The video encoder failed"},
		   {OBS_OUTPUT_UNSUPPORTED, "This file type can't hold the chosen video or sound"}};
	int code = (int)os_atomic_load_long(&stop_code);
	obs_data_t *d = ev_new("stopped");
	stats(d);
	obs_data_set_string(d, "path", S.path.array);
	obs_data_set_string(d, "reason", S.stop_reason);
	if (code != OBS_OUTPUT_SUCCESS) {
		const char *text = "The recording stopped unexpectedly", *last = obs_output_get_last_error(S.output);
		for (size_t i = 0; i < sizeof(ERR) / sizeof(ERR[0]); i++)
			if (ERR[i].code == code) text = ERR[i].text;
		if (disk_free() < 20ULL << 20) text = "The disk is full";
		obs_data_set_string(d, "error", text);
		if (last && *last) obs_data_set_string(d, "detail", last);
	}
	S.recording = S.paused = S.stopping = false;
	os_inhibit_sleep_set_active(S.inhibit, false);
	if (code != OBS_OUTPUT_ENCODE_ERROR) {
		release_output();
		ev_send(d);
		return;
	}
	/* Nothing recorded yet: Bolo starts again with another encoder. */
	bool empty = obs_output_get_total_frames(S.output) == 0;
	obs_data_set_string(d, "failed_encoder", S.family);
	obs_data_set_bool(d, "empty", empty);
	bool ok = release_in_time(empty ? 500 : 5000);
	ev_send(d);
	if (!ok) {
		blog(LOG_WARNING, "The encoder is stuck: ending the recorder");
		fflush(NULL);
		_exit(3); /* Bolo starts a new one */
	}
}

/* ---------------------------------------------------------------- preview: a small JPEG, on OBS's graphics thread */

static struct {
	volatile bool on;
	volatile uint32_t want_w, fps; /* 0: 640 wide, 2 a second */
	uint64_t next;
	gs_texrender_t *tex;
	gs_stagesurf_t *stage;
	uint32_t w, h;
	bool staged;
	AVCodecContext *enc;
	struct SwsContext *sws;
	AVFrame *frame;
	AVPacket *pkt;
} P;

static void preview_free(void)
{
	gs_stagesurface_destroy(P.stage);
	P.stage = NULL;
	avcodec_free_context(&P.enc);
	av_frame_free(&P.frame);
	sws_freeContext(P.sws);
	P.sws = NULL;
	P.staged = false;
}

static bool preview_init(uint32_t w, uint32_t h)
{
	preview_free();
	P.w = w;
	P.h = h;
	P.stage = gs_stagesurface_create(w, h, GS_BGRA);
	const AVCodec *c = avcodec_find_encoder(AV_CODEC_ID_MJPEG);
	if (!c || !P.stage) return false;
	P.enc = avcodec_alloc_context3(c);
	P.enc->width = w;
	P.enc->height = h;
	P.enc->pix_fmt = AV_PIX_FMT_YUV420P;
	P.enc->color_range = AVCOL_RANGE_JPEG;
	P.enc->time_base = (AVRational){1, 2};
	P.enc->flags |= AV_CODEC_FLAG_QSCALE;
	P.enc->global_quality = FF_QP2LAMBDA * 5;
	P.enc->strict_std_compliance = FF_COMPLIANCE_UNOFFICIAL;
	if (avcodec_open2(P.enc, c, NULL) < 0) return false;
	P.frame = av_frame_alloc();
	P.frame->format = P.enc->pix_fmt;
	P.frame->width = w;
	P.frame->height = h;
	P.sws = sws_getContext(w, h, AV_PIX_FMT_BGRA, w, h, AV_PIX_FMT_YUV420P, SWS_BILINEAR, NULL, NULL, NULL);
	if (!P.pkt) P.pkt = av_packet_alloc();
	return P.sws && av_frame_get_buffer(P.frame, 0) >= 0;
}

static void preview_send(uint8_t *data, uint32_t linesize)
{
	static const char b64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	const uint8_t *in[] = {data};
	int ls[] = {(int)linesize};
	if (av_frame_make_writable(P.frame) < 0) return;
	sws_scale(P.sws, in, ls, 0, P.h, P.frame->data, P.frame->linesize);
	P.frame->quality = P.enc->global_quality;
	if (avcodec_send_frame(P.enc, P.frame) < 0 || avcodec_receive_packet(P.enc, P.pkt) < 0) return;
	size_t n = P.pkt->size, o = 0;
	char *s = bmalloc((n + 2) / 3 * 4 + 1);
	for (size_t i = 0; i < n; i += 3) {
		uint32_t v = P.pkt->data[i] << 16 | (i + 1 < n ? P.pkt->data[i + 1] << 8 : 0) | (i + 2 < n ? P.pkt->data[i + 2] : 0);
		s[o++] = b64[v >> 18];
		s[o++] = b64[v >> 12 & 63];
		s[o++] = i + 1 < n ? b64[v >> 6 & 63] : '=';
		s[o++] = i + 2 < n ? b64[v & 63] : '=';
	}
	s[o] = 0;
	av_packet_unref(P.pkt);
	obs_data_t *d = ev_new("preview");
	obs_data_set_string(d, "jpeg", s);
	bfree(s);
	ev_send(d);
}

static void on_rendered(void *param)
{
	UNUSED_PARAMETER(param);
	if (!P.on) return;
	if (P.staged) { /* copied to memory during the last frame: no waiting for the GPU */
		uint8_t *data;
		uint32_t ls;
		P.staged = false;
		if (gs_stagesurface_map(P.stage, &data, &ls)) {
			preview_send(data, ls);
			gs_stagesurface_unmap(P.stage);
		}
		return;
	}
	uint64_t now = os_gettime_ns();
	if (now < P.next) return;
	P.next = now + 1000000000ULL / (P.fps ? P.fps : 2);
	struct obs_video_info v;
	if (!obs_get_video_info(&v)) return;
	uint32_t w = (P.want_w ? P.want_w : 640) & ~1u, h = (uint32_t)((uint64_t)w * v.base_height / v.base_width) & ~1u;
	if (h < 2) return;
	if ((w != P.w || h != P.h || !P.stage) && !preview_init(w, h)) {
		P.on = false;
		return;
	}
	if (!P.tex) P.tex = gs_texrender_create(GS_BGRA, GS_ZS_NONE);
	gs_texrender_reset(P.tex);
	if (gs_texrender_begin(P.tex, w, h)) {
		struct vec4 black;
		vec4_zero(&black);
		gs_clear(GS_CLEAR_COLOR, &black, 0, 0);
		gs_ortho(0, (float)v.base_width, 0, (float)v.base_height, -100, 100);
		gs_blend_state_push();
		gs_blend_function(GS_BLEND_ONE, GS_BLEND_ZERO);
		obs_render_main_texture();
		gs_blend_state_pop();
		gs_texrender_end(P.tex);
		gs_stage_texture(P.stage, gs_texrender_get_texture(P.tex));
		P.staged = true;
	}
}

/* ---------------------------------------------------------------- recommended settings: measured, not guessed */

/* Encode the test picture for `ms`; returns the share of frames that came too late, or -1 if it did not start. */
static double trial(const struct enc *e, uint32_t w, uint32_t h, int fps, int max_h, int ms)
{
	if (!set_video(w, h, fps, max_h, e->codec)) return -1;
	struct obs_video_info v;
	obs_get_video_info(&v);
	obs_data_t *s = obs_data_create();
	obs_data_set_int(s, "fps", fps);
	obs_source_t *pic = obs_source_create_private("bolo_test", "benchmark", s);
	obs_data_release(s);
	obs_scene_t *scene = obs_scene_create_private("benchmark");
	obs_sceneitem_t *it = obs_scene_add(scene, pic);
	struct vec2 full = {.x = (float)v.base_width, .y = (float)v.base_height};
	obs_sceneitem_set_bounds_type(it, OBS_BOUNDS_STRETCH);
	obs_sceneitem_set_bounds(it, &full);
	obs_set_output_source(0, obs_scene_get_source(scene));
	os_sleep_ms(300);
	obs_data_t *cfg = obs_data_create();
	double bad = -1;
	const char *why = start_output(e, cfg, NULL, true);
	if (!why) {
		os_sleep_ms(500); /* starting up is not what is measured */
		uint32_t t0 = obs_get_total_frames(), l0 = obs_get_lagged_frames(), k0 = enc_skipped();
		os_sleep_ms(ms);
		uint32_t n = obs_get_total_frames() - t0, late = obs_get_lagged_frames() - l0 + enc_skipped() - k0;
		bad = f_stopped ? -1 : n ? (double)late / n : 1;
		obs_output_stop(S.output);
		for (int i = 0; i < 100 && !f_stopped; i++) os_sleep_ms(50);
		if (!f_stopped) obs_output_force_stop(S.output);
		if (bad >= 0) release_output();
		else if (!release_in_time(3000)) {
			ev_error("The %s encoder does not work here. Choose another one under Encoder settings", e->label);
			fflush(NULL);
			_exit(3);
		}
		f_stopped = false;
	}
	blog(LOG_INFO, "trial %s %ux%u %d fps: %s%.4f", e->id, v.output_width, v.output_height, fps, why ? why : "late ", bad);
	obs_data_release(cfg);
	obs_set_output_source(0, obs_scene_get_source(S.scene));
	obs_scene_release(scene);
	obs_source_release(pic);
	return bad;
}

/* {"cmd": "recommend", "width", "height", "motion": bool}: the screen size, and whether movement matters (60 fps) */
static void recommend(obs_data_t *c)
{
	if (S.recording) {
		ev_error("Stop the recording first");
		return;
	}
	close_source();
	uint32_t w = (uint32_t)cfg_int(c, "width", 1920), h = (uint32_t)cfg_int(c, "height", 1080);
	int want = obs_data_get_bool(c, "motion") ? 60 : 30;
	int heights[] = {0, 1440, 1080, 720};
	const struct enc *best = NULL;
	int fps = want, height = 0;
	double late = 0;
	obs_data_array_t *tests = obs_data_array_create();
	for (size_t i = 0; i < N_ENC && !best; i++) {
		const struct enc *e = &ENCODERS[i];
		if (strcmp(e->codec, "h264") != 0 || !enc_exists(e->id)) continue;
		for (size_t k = 0; k < 4 && !best; k++) {
			if (heights[k] >= (int)h) continue;
			for (int f = want; f >= 30 && !best; f -= 30) {
				double bad = trial(e, w, h, f, heights[k], 2500);
				obs_data_t *t = obs_data_create();
				obs_data_set_string(t, "encoder", e->label);
				obs_data_set_int(t, "height", heights[k] ? heights[k] : (int)h);
				obs_data_set_int(t, "fps", f);
				obs_data_set_double(t, "late", bad);
				obs_data_array_push_back(tests, t);
				obs_data_release(t);
				if (bad < 0) goto next; /* this encoder does not work here at any size */
				if (bad <= 0.01) {
					best = e;
					fps = f;
					height = heights[k];
					late = bad;
				}
			}
		}
	next:;
	}
	obs_data_t *d = ev_new("recommended");
	obs_data_set_array(d, "tests", tests);
	obs_data_array_release(tests);
	obs_data_set_bool(d, "ok", best != NULL);
	obs_data_set_string(d, "encoder", best ? best->family : "x264");
	obs_data_set_string(d, "encoder_label", best ? best->label : "Processor (x264)");
	obs_data_set_int(d, "fps", best ? fps : 30);
	obs_data_set_int(d, "height", best ? height : 720);
	obs_data_set_double(d, "late", late);
	ev_send(d);
}

/* ---------------------------------------------------------------- start-up */

static void add_list(obs_data_t *d, const char *key, const char *source, const char *prop)
{
	obs_data_array_t *a = obs_data_array_create();
	/* OBS's plugins crash when asked without a source, so make one just for the question */
	obs_source_t *src = obs_source_create_private(source, "list", NULL);
	obs_properties_t *ps = src ? obs_source_properties(src) : NULL;
	obs_property_t *p = ps ? obs_properties_get(ps, prop) : NULL;
	bool num = p && obs_property_list_format(p) == OBS_COMBO_FORMAT_INT;
	for (size_t i = 0; p && i < obs_property_list_item_count(p); i++) {
		if (obs_property_list_item_disabled(p, i)) continue;
		obs_data_t *o = obs_data_create();
		char n[32];
		snprintf(n, sizeof(n), "%lld", num ? (long long)obs_property_list_item_int(p, i) : 0LL);
		obs_data_set_string(o, "id", num ? n : obs_property_list_item_string(p, i));
		obs_data_set_string(o, "name", obs_property_list_item_name(p, i));
		obs_data_array_push_back(a, o);
		obs_data_release(o);
	}
	obs_properties_destroy(ps);
	obs_source_release(src);
	obs_data_set_array(d, key, a);
	obs_data_array_release(a);
}

/* Asked of the kernel: OBS's webcam plugin can only list devices once a camera is in use. */
static void add_cameras(obs_data_t *d)
{
	obs_data_array_t *a = obs_data_array_create();
	for (int i = 0; i < 64; i++) {
		char dev[32];
		struct v4l2_capability cap = {0};
		snprintf(dev, sizeof(dev), "/dev/video%d", i);
		int fd = open(dev, O_RDWR | O_NONBLOCK | O_CLOEXEC);
		if (fd < 0) continue;
		if (ioctl(fd, VIDIOC_QUERYCAP, &cap) == 0) {
			uint32_t c = cap.capabilities & V4L2_CAP_DEVICE_CAPS ? cap.device_caps : cap.capabilities;
			if (c & V4L2_CAP_VIDEO_CAPTURE) {
				obs_data_t *o = obs_data_create();
				obs_data_set_string(o, "id", dev);
				obs_data_set_string(o, "name", (const char *)cap.card);
				obs_data_array_push_back(a, o);
				obs_data_release(o);
			}
		}
		close(fd);
	}
	obs_data_set_array(d, "cameras", a);
	obs_data_array_release(a);
}

static void hello(void)
{
	bool wayland = obs_get_nix_platform() == OBS_NIX_PLATFORM_WAYLAND;
	obs_data_t *d = ev_new("hello");
	obs_data_set_string(d, "obs", obs_get_version_string());
	obs_data_set_string(d, "platform", wayland ? "wayland" : "x11");
	obs_enter_graphics();
	const char *gpu = gs_get_device_name() ? gs_get_device_name() : "";
	obs_data_set_string(d, "gpu", gpu);
	obs_leave_graphics();
	obs_data_array_t *a = obs_data_array_create();
	for (size_t i = 0; i < N_ENC; i++) {
		if (!enc_exists(ENCODERS[i].id)) continue;
		obs_data_t *o = obs_data_create();
		obs_data_set_string(o, "family", ENCODERS[i].family);
		obs_data_set_string(o, "codec", ENCODERS[i].codec);
		obs_data_set_string(o, "label", ENCODERS[i].label);
		obs_data_array_push_back(a, o);
		obs_data_release(o);
	}
	obs_data_set_array(d, "encoders", a);
	obs_data_array_release(a);
	/* on Wayland the desktop has its own picker, and apps can't list windows */
	bool screen = false, window = false;
	const char *t;
	for (size_t i = 0; obs_enum_source_types(i, &t); i++) {
		screen |= strcmp(t, wayland ? "pipewire-desktop-capture-source" : "xshm_input_v2") == 0;
		window |= strcmp(t, wayland ? "pipewire-window-capture-source" : "xcomposite_input") == 0;
	}
	obs_data_set_bool(d, "screen", screen);
	obs_data_set_bool(d, "window", window);
	if (!wayland) {
		add_list(d, "screens", "xshm_input_v2", "screen");
		add_list(d, "windows", "xcomposite_input", "capture_window");
	}
	add_cameras(d);
	ev_send(d);
}

static bool start_obs(void)
{
	char *root = os_get_executable_path_ptr("");
	/* OBS finds its plugins next to the program, but also looks relative to the current folder: make that ours too */
	if (!root || chdir(root) != 0) return false;
	const char *display = getenv("WAYLAND_DISPLAY"), *type = getenv("XDG_SESSION_TYPE");
	void *dpy = NULL;
	if ((display && *display) || (type && strcmp(type, "wayland") == 0)) dpy = wl_display_connect(NULL);
	if (dpy) {
		obs_set_nix_platform(OBS_NIX_PLATFORM_WAYLAND);
	} else {
		XInitThreads();
		dpy = XOpenDisplay(NULL);
		if (!dpy) return false;
		obs_set_nix_platform(OBS_NIX_PLATFORM_X11_EGL);
	}
	obs_set_nix_platform_display(dpy);
	if (!obs_startup("en-US", NULL, NULL)) return false;
	bfree(root);
	static const char *mods[] = {"linux-capture", "linux-pipewire", "linux-pulseaudio", "linux-v4l2", "obs-ffmpeg",
				     "obs-nvenc", "obs-outputs", "obs-x264"};
	for (size_t i = 0; i < sizeof(mods) / sizeof(mods[0]); i++) obs_add_safe_module(mods[i]);
	struct obs_audio_info a = {.samples_per_sec = 48000, .speakers = SPEAKERS_STEREO};
	if (!obs_reset_audio(&a) || !set_video(1920, 1080, 30, 0, "h264")) return false;
	obs_register_source(&test_info);
	obs_load_all_modules();
	obs_post_load_modules();
	S.scene = obs_scene_create(SCENE_NAME);
	obs_set_output_source(0, obs_scene_get_source(S.scene));
	obs_add_main_rendered_callback(on_rendered, NULL);
	return true;
}

/* ---------------------------------------------------------------- main loop */

static bool command(const char *line) /* false = quit */
{
	obs_data_t *c = obs_data_create_from_json(line);
	if (!c) return true;
	const char *cmd = obs_data_get_string(c, "cmd");
	bool go_on = true;
	if (!strcmp(cmd, "open")) open_source(c);
	else if (!strcmp(cmd, "record")) record(obs_data_get_string(c, "path"));
	else if (!strcmp(cmd, "pause")) set_pause(true);
	else if (!strcmp(cmd, "resume")) set_pause(false);
	else if (!strcmp(cmd, "stop")) stop("");
	else if (!strcmp(cmd, "camera")) { if (S.cfg && S.ready) set_camera(c); }
	else if (!strcmp(cmd, "audio")) reopen_audio();
	else if (!strcmp(cmd, "preview")) {
		P.want_w = (uint32_t)obs_data_get_int(c, "width");
		P.fps = (uint32_t)obs_data_get_int(c, "fps");
		P.on = obs_data_get_bool(c, "on");
	}
	else if (!strcmp(cmd, "recommend")) recommend(c);
	else if (!strcmp(cmd, "hello")) hello();
	else if (!strcmp(cmd, "close")) { if (!S.recording) close_source(); }
	else if (!strcmp(cmd, "quit")) go_on = false;
	obs_data_release(c);
	return go_on;
}

static void tick(void)
{
	static uint64_t last;
	if (f_stopped && S.recording) {
		f_stopped = false;
		finished();
	}
	if (S.stopping && os_gettime_ns() - S.t_stop > 30000000000ULL) {
		S.t_stop = os_gettime_ns();
		obs_output_force_stop(S.output);
	}
	if (f_cancelled) {
		f_cancelled = false;
		if (!S.ready) {
			close_source();
			ev_source("cancelled");
		}
	}
	if (f_lost) {
		f_lost = false;
		if (S.ready) {
			ev_source("lost");
			if (!S.recording) close_source();
		}
	}
	if (S.want == WANT_SOURCE && S.screen) {
		uint32_t w = obs_source_get_width(S.screen), h = obs_source_get_height(S.screen);
		if (w > 1 && h > 1 && (w != S.src_w || h != S.src_h) && !S.recording) source_ready(w, h);
	}
	uint64_t now = os_gettime_ns();
	/* on Wayland the user may take any time to choose; on X11 the picture comes at once or not at all */
	if (S.want == WANT_SOURCE && !S.ready && now - S.t_open > 8000000000ULL && obs_get_nix_platform() != OBS_NIX_PLATFORM_WAYLAND) {
		close_source();
		ev_error("No picture came from that screen or window. If the window is minimised, open it and try again");
		ev_source("cancelled");
	}
	if (S.recording && now - last >= 1000000000ULL) {
		last = now;
		obs_data_t *d = ev_new("stats");
		stats(d);
		uint64_t left = (uint64_t)obs_data_get_int(d, "disk_free");
		ev_send(d);
		if (left < DISK_STOP) stop("disk");
	}
}

int main(void)
{
	/* events keep the real stdout; whatever a library prints goes to the log */
	int fd = dup(STDOUT_FILENO);
	events = fdopen(fd, "w");
	dup2(STDERR_FILENO, STDOUT_FILENO);
	if (!events || pipe(wake) != 0) return 1;
	fcntl(fd, F_SETFD, FD_CLOEXEC);
	for (int i = 0; i < 2; i++) {
		fcntl(wake[i], F_SETFL, O_NONBLOCK);
		fcntl(wake[i], F_SETFD, FD_CLOEXEC);
	}
	signal(SIGPIPE, SIG_IGN);
	signal(SIGTERM, on_signal);
	signal(SIGINT, on_signal);
	base_set_log_handler(on_log, NULL);
	if (!start_obs()) {
		ev_error("The recorder could not start: no usable graphics driver or desktop session was found");
		return 2;
	}
	hello();

	struct dstr in = {0};
	bool run = true;
	while (run && !f_term) {
		struct pollfd p[2] = {{.fd = STDIN_FILENO, .events = POLLIN}, {.fd = wake[0], .events = POLLIN}};
		/* the screen-sharing plugin gets its answers through GLib's default loop, which nobody else runs here */
		while (g_main_context_iteration(NULL, FALSE)) {}
		poll(p, 2, S.want == WANT_SOURCE && !S.ready ? 20 : 200);
		char buf[4096];
		if (p[1].revents) while (read(wake[0], buf, sizeof(buf)) > 0) {}
		if (p[0].revents) {
			ssize_t n = read(STDIN_FILENO, buf, sizeof(buf));
			if (n <= 0) break; /* Bolo is gone */
			dstr_ncat(&in, buf, n);
			char *nl;
			while (run && in.array && (nl = strchr(in.array, '\n'))) {
				*nl = 0;
				run = command(in.array);
				dstr_remove(&in, 0, nl - in.array + 1);
			}
		}
		tick();
	}
	/* finish the file whatever the reason for leaving */
	stop("quit");
	for (int i = 0; i < 700 && S.recording; i++) {
		os_sleep_ms(50);
		tick();
	}
	P.on = false;
	obs_remove_main_rendered_callback(on_rendered, NULL);
	obs_enter_graphics();
	preview_free();
	gs_texrender_destroy(P.tex);
	obs_leave_graphics();
	close_source();
	obs_set_output_source(0, NULL);
	obs_scene_release(S.scene);
	os_inhibit_sleep_destroy(S.inhibit);
	obs_shutdown();
	return 0;
}
