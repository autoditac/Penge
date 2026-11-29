#include <linux/bpf.h>
#include <linux/ip.h>

#define SEC(name) __attribute__((section(name), used))

static __u64 (*get_netns_cookie)(void *) = (void *) BPF_FUNC_get_netns_cookie;

SEC("cgroup_skb/ingress")
int penge_loopback_ingress(struct __sk_buff *skb)
{
    void *data = (void *)(long)skb->data;
    void *end = (void *)(long)skb->data_end;
    struct iphdr *ip = data;

    if ((void *)(ip + 1) > end)
        return 0;
    if (ip->version == 4 &&
        (ip->saddr & __builtin_bswap32(0xff000000)) == __builtin_bswap32(0x7f000000)) {
        __u64 cookie = get_netns_cookie(skb);
        __u64 initial = get_netns_cookie(0);
        return cookie && initial && cookie != initial;
    }
    return 1;
}

char _license[] SEC("license") = "GPL";
