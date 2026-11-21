#include <libproc.h>
#include <node_api.h>

static napi_value shell_directory(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value arg;
    int32_t pid;
    napi_get_cb_info(env, info, &argc, &arg, NULL, NULL);
    if (argc != 1 || napi_get_value_int32(env, arg, &pid) != napi_ok || pid <= 0) {
        napi_throw_type_error(env, NULL, "Invalid shell PID");
        return NULL;
    }

    struct proc_vnodepathinfo paths;
    if (proc_pidinfo(pid, PROC_PIDVNODEPATHINFO, 0, &paths, sizeof(paths)) != sizeof(paths)
        || paths.pvi_cdir.vip_path[0] != '/') {
        napi_throw_error(env, NULL, "无法读取当前窗格的工作目录。");
        return NULL;
    }
    napi_value directory;
    napi_create_string_utf8(env, paths.pvi_cdir.vip_path, NAPI_AUTO_LENGTH, &directory);
    return directory;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    napi_create_function(env, "shellDirectory", NAPI_AUTO_LENGTH, shell_directory, NULL, &fn);
    return fn;
}
