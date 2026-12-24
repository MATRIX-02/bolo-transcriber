/* OBS's PipeWire plugin uses one function from GLib 2.76; Ubuntu 22.04, our oldest supported system, has 2.72. */
#pragma once
#if defined(__has_include) && __has_include(<glib.h>)
#include <glib.h>
#include <glib/gstdio.h>
#if !GLIB_CHECK_VERSION(2, 76, 0)
static inline gboolean g_clear_fd(int *fd, GError **error)
{
	int old = *fd;
	*fd = -1;
	return old < 0 ? TRUE : g_close(old, error);
}
#endif
#endif
