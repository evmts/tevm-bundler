// The part of the stable N-API ABI (version 8 and below) that solgraph calls.
#ifndef SG_NAPI_MIN_H
#define SG_NAPI_MIN_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef struct napi_env__ *napi_env;
typedef struct napi_value__ *napi_value;
typedef struct napi_ref__ *napi_ref;
typedef struct napi_handle_scope__ *napi_handle_scope;
typedef struct napi_callback_info__ *napi_callback_info;
typedef int napi_status; // 0 is napi_ok
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);
typedef void (*napi_finalize)(napi_env, void *data, void *hint);

#define NAPI extern __attribute__((visibility("default")))
NAPI napi_status napi_get_undefined(napi_env, napi_value *);
NAPI napi_status napi_create_function(napi_env, const char *, size_t, napi_callback, void *, napi_value *);
NAPI napi_status napi_set_named_property(napi_env, napi_value, const char *, napi_value);
NAPI napi_status napi_get_cb_info(napi_env, napi_callback_info, size_t *, napi_value *, napi_value *, void **);
NAPI napi_status napi_get_value_string_utf8(napi_env, napi_value, char *, size_t, size_t *);
NAPI napi_status napi_create_string_utf8(napi_env, const char *, size_t, napi_value *);
NAPI napi_status napi_create_string_latin1(napi_env, const char *, size_t, napi_value *);
NAPI napi_status napi_create_uint32(napi_env, uint32_t, napi_value *);
NAPI napi_status napi_get_value_uint32(napi_env, napi_value, uint32_t *);
NAPI napi_status napi_create_array_with_length(napi_env, size_t, napi_value *);
NAPI napi_status napi_get_array_length(napi_env, napi_value, uint32_t *);
NAPI napi_status napi_set_element(napi_env, napi_value, uint32_t, napi_value);
NAPI napi_status napi_get_element(napi_env, napi_value, uint32_t, napi_value *);
NAPI napi_status napi_create_external(napi_env, void *, napi_finalize, void *, napi_value *);
NAPI napi_status napi_get_value_external(napi_env, napi_value, void **);
NAPI napi_status napi_create_reference(napi_env, napi_value, uint32_t, napi_ref *);
NAPI napi_status napi_get_reference_value(napi_env, napi_ref, napi_value *);
NAPI napi_status napi_delete_reference(napi_env, napi_ref);
NAPI napi_status napi_open_handle_scope(napi_env, napi_handle_scope *);
NAPI napi_status napi_close_handle_scope(napi_env, napi_handle_scope);
#endif
