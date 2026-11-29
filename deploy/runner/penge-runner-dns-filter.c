#include <linux/bpf.h>
#include <linux/ip.h>

#ifndef PENGE_DNS_ROUTER_IPV4
#error "PENGE_DNS_ROUTER_IPV4 must be defined in host byte order"
#endif

#define SEC(name) __attribute__((section(name), used))

static __u64 (*get_netns_cookie)(void *) = (void *) BPF_FUNC_get_netns_cookie;

SEC("cgroup_skb/egress")
int penge_dns_egress(struct __sk_buff *skb)
{
    void *data = (void *)(long)skb->data;
    void *end = (void *)(long)skb->data_end;
    struct iphdr *ip = data;
    unsigned char *transport;
    unsigned short port;

    if ((void *)(ip + 1) > end)
        return 0;
    if (ip->version != 4)
        return 1;
    if ((ip->daddr & __builtin_bswap32(0xff000000)) == __builtin_bswap32(0x7f000000)) {
        __u64 cookie = get_netns_cookie(skb);
        __u64 initial = get_netns_cookie(0);
        return cookie && initial && cookie != initial;
    }
    if (ip->daddr != __builtin_bswap32(PENGE_DNS_ROUTER_IPV4))
        return 1;
    if (ip->ihl < 5 || (ip->frag_off & __builtin_bswap16(0x3fff)))
        return 0;
    if (ip->protocol != 6 && ip->protocol != 17)
        return 0;
    transport = data + ip->ihl * 4;
    if (transport + 4 > (unsigned char *)end)
        return 0;
    port = (transport[2] << 8) | transport[3];
    return port == 53;
}

char _license[] SEC("license") = "GPL";
