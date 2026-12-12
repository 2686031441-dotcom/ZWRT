#define _GNU_SOURCE
#include <errno.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <fcntl.h>
#include <linux/if_tun.h>
#include <net/if.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <signal.h>
#include <sys/stat.h>
#include <sys/wait.h>

static void ck(int good,const char *s){if(!good){perror(s);exit(1);}}
static int make_tun(const char *name)
{
	struct ifreq q={.ifr_flags=IFF_TUN|IFF_NO_PI};
	snprintf(q.ifr_name,sizeof(q.ifr_name),"%s",name);
	int fd=open("/dev/net/tun",O_RDWR|O_NONBLOCK|O_CLOEXEC);
	ck(fd>=0&&ioctl(fd,TUNSETIFF,&q)==0,"real TUN");
	return fd;
}
static int exchange(const char *method,const char *path,const char *body,char *response,size_t limit) {
 int fd=socket(AF_INET,SOCK_STREAM,0); if(fd<0)return 0;
 struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(19097),.sin_addr.s_addr=htonl(INADDR_LOOPBACK)};
 struct timeval timeout={.tv_sec=2};
 setsockopt(fd,SOL_SOCKET,SO_RCVTIMEO,&timeout,sizeof(timeout));
 if(connect(fd,(void *)&a,sizeof(a))<0){close(fd);return 0;}
 char request[512];int n=snprintf(request,sizeof(request),"%s %s HTTP/1.0\r\nHost: 127.0.0.1\r\nAuthorization: Bearer isolated-lab\r\nContent-Type: application/json\r\nContent-Length: %zu\r\nConnection: close\r\n\r\n%s",method,path,strlen(body),body);
 if(n<0 || n>=(int)sizeof(request) || send(fd,request,n,MSG_NOSIGNAL)!=n){close(fd);return 0;}
 size_t got=0;while(got+1<limit){ssize_t r=read(fd,response+got,limit-got-1);if(r<=0)break;got+=r;}
 close(fd);response[got]=0;int code=0;sscanf(response,"HTTP/%*s %d",&code);return code;
}
static int socketat(int type, const char *ip, int port)
{
	int f=socket(AF_INET,type|SOCK_CLOEXEC,0);
	struct sockaddr_in a={.sin_family=AF_INET,.sin_port=htons(port)};
	struct timeval tv={.tv_sec=5};
	inet_pton(AF_INET,ip,&a.sin_addr);
	ck(f>=0&&bind(f,(void *)&a,sizeof(a))==0,"fixture bind");
	setsockopt(f,SOL_SOCKET,SO_RCVTIMEO,&tv,sizeof(tv));
	return f;
}
static void exact(int fd, unsigned char *p, size_t n)
{
	while(n){
		ssize_t r=read(fd,p,n);
		ck(r>0,"SOCKS negotiation");
		p+=r;n-=r;
	}
}
static const unsigned char request[20] = {0,1,0,0,0x21,0x12,0xa4,0x42,0x52,0,0,0x11,5,6,7,8,9,10,11,12};
static const unsigned char attr[12] = {0,0x20,0,8,0,1,0x81,0x20,0xe1,0x12,0xa6,0x56};
int main(int argc,char **argv)
{
	ck(unshare(CLONE_NEWNET)==0,"isolated networking");
	ck(system("echo 1 >/proc/sys/net/ipv6/conf/all/disable_ipv6; /sbin/ip link set lo up; /sbin/ip link add zxguest type veth peer name zxsrc && /sbin/ip link add zxbr type bridge && /sbin/ip link set zxguest master zxbr && /sbin/ip -4 addr add 192.0.2.1/24 dev zxbr && /sbin/ip link set zxguest up && /sbin/ip link set zxbr up")==0,"private wired virtual LAN");
	int ready[2],go[2];
	ck(pipe2(ready,O_CLOEXEC)==0&&pipe2(go,O_CLOEXEC)==0,"client sync");
	int child=fork();ck(child>=0,"launch isolated LAN client");
	char token;
	if(!child){
		ck(unshare(CLONE_NEWNET)==0&&write(ready[1],"r",1)==1,"child namespace ready");
		ck(read(go[0],&token,1)==1,"parent arms exact tuple");
		ck(system("/sbin/ip link set lo up; /sbin/ip -4 addr add 192.0.2.20/24 dev zxsrc && /sbin/ip link set zxsrc up && /sbin/ip -4 route add 198.51.100.111/32 via 192.0.2.1 dev zxsrc onlink")==0,"private LAN client route");
		int client=socketat(SOCK_DGRAM,"192.0.2.20",41010);
		struct sockaddr_in dst={.sin_family=AF_INET,.sin_port=htons(41011)};
		inet_pton(AF_INET,"198.51.100.111",&dst.sin_addr);
		ck(sendto(client,request,sizeof(request),0,(void *)&dst,sizeof(dst))==20,"ordinary client UDP seed");
		unsigned char b[64];
		ck(recv(client,b,sizeof(b),0)==32&&b[0]==1&&b[1]==1&&
		   !memcmp(b+4,request+4,16)&&!memcmp(b+20,attr,sizeof(attr)),"independent LAN client gets exact matching response");
		puts("SR1010_JOINT_INDEPENDENT_CLIENT_REAL_REPLY_52000011");
		exit(0);
	}
	ck(read(ready[0],&token,1)==1,"peer namespace active");
	char cmd[128];snprintf(cmd,sizeof(cmd),"/sbin/ip link set zxsrc netns %d",child);
	ck(system(cmd)==0,"move client veth");
	int tf=make_tun("zxwitness");
	ck(system("/sbin/ip link set zxwitness up && /sbin/ip -4 route add 198.51.100.111/32 dev zxwitness table 70 && /sbin/ip -4 rule add fwmark 0x162 table 70 && echo 1 >/proc/sys/net/ipv4/ip_forward")==0,"normal routing into TUN");
	ck(system("/sbin/nft add table ip zx && /sbin/nft 'add chain ip zx in { type filter hook prerouting priority -150; policy accept; }' && /sbin/nft 'add rule ip zx in iifname \"zxbr\" ip daddr 198.51.100.111 udp dport 41011 ct state { new, established } counter meta mark set 0x162'")==0,"actual nft/conntrack classify the real seed");
	int srv=socketat(SOCK_STREAM,"127.0.0.1",19096),relay=socketat(SOCK_DGRAM,"127.0.0.1",19095);
	ck(listen(srv,2)==0,"private socks peer");
	ck(mkdir("/lab",0700)==0 || errno==EEXIST,"lab home");
	FILE *f=fopen("/lab/start.yaml","w");ck(f!=NULL,"Prism config");
	fputs("mode: rule\nlog-level: info\nexternal-controller: 127.0.0.1:19097\nsecret: isolated-lab\n"
	      "tun:\n  enable: true\n  device: zxwitness\n  file-descriptor: 3\n  stack: gvisor\n  auto-route: false\n"
	      "  auto-detect-interface: false\nproxies:\n  - {name: LAB-PROXY, type: socks5, server: 127.0.0.1, port: 19096, udp: true}\n"
	      "  - {name: LAB-OTHER, type: socks5, server: 127.0.0.1, port: 19096, udp: true}\n"
          "proxy-groups:\n  - {name: LAB-GROUP, type: select, proxies: [LAB-PROXY, LAB-OTHER], default-selected: LAB-PROXY}\n"
          "  - {name: LAB-FALLBACK, type: fallback, proxies: [LAB-PROXY, LAB-OTHER], interval: 0}\n"
          "  - {name: LAB-AUTO, type: url-test, proxies: [LAB-PROXY, LAB-OTHER], interval: 0}\n"
          "profile:\n  store-selected: true\nrules:\n  - MATCH,LAB-GROUP\n",f);
	ck(fclose(f)==0,"write config");
	int pid=fork();ck(pid>=0,"launch full Prism");
	if(!pid){
		if(dup2(tf,3)!=3||fcntl(3,F_SETFD,0)<0)_exit(44);
		if(setenv("SR1010_PRIVATE_JOIN_LAB","exact",1))_exit(46);
		execl("/prism-fence","prism-fence","-d","/lab","-f","/lab/start.yaml",NULL);
		_exit(45);
	}
	char status[8192];int code=0;
	for(int i=0;i<80;i++) {
		code=exchange("GET","/configs","",status,sizeof(status));
		if(code==200)break;
		usleep(100000);
	}
	ck(code==200,"real Prism controller");
	ck(access("/tmp/sr1010-prism-bound",F_OK)==0,"actual Prism process bound exact read fd");
	usleep(450000);
	printf("SR1010_JOINT_EXPECT physical=%u bridge=%u tun=%u prism=%d\n",
		if_nametoindex("zxguest"),if_nametoindex("zxbr"),if_nametoindex("zxwitness"),pid);
	fflush(stdout);
	ck(write(go[1],"g",1)==1,"client transmits unique transaction");
	int conn=accept4(srv,NULL,NULL,SOCK_CLOEXEC);
	ck(conn>=0,"Prism actually connects via SOCKS");
	struct timeval tv={.tv_sec=5};setsockopt(conn,SOL_SOCKET,SO_RCVTIMEO,&tv,sizeof(tv));
	unsigned char b[256];
	exact(conn,b,2);ck(b[0]==5&&b[1]>0,"SOCKS5 greeting");
	exact(conn,b,b[1]);ck(send(conn,(unsigned char[]){5,0},2,0)==2,"accept noauth");
	exact(conn,b,4);ck(b[0]==5&&b[1]==3&&b[3]==1,"UDP associate");
	exact(conn,b,6);
	ck(send(conn,(unsigned char[]){5,0,0,1,127,0,0,1,19095>>8,19095&255},10,0)==10,"relay address");
	struct sockaddr_in remote;socklen_t nn=sizeof(remote);
	ssize_t n=recvfrom(relay,b,sizeof(b),0,(void *)&remote,&nn);
	ck(n==30&&!memcmp(b,(unsigned char[]){0,0,0,1,198,51,100,111,0xa0,0x33},10)&&!memcmp(b+10,request,20),
	   "exact same ordinary seed reached actual proxy peer");
	puts("SR1010_JOINT_SOCKS_EXACT_STUN_NONCE_52000011");
	b[10]=1;b[11]=1;b[13]=12;memcpy(b+30,attr,sizeof(attr));
	ck(sendto(relay,b,42,0,(void *)&remote,nn)==42,"return matching transaction");
	int childstatus;ck(waitpid(child,&childstatus,0)==child&&childstatus==0,"verify independent LAN client");
	puts("SR1010_JOINT_PROBE_SUCCESS");
        if(argc==2 && !strcmp(argv[1],"guards")) {
          ck(exchange("PATCH","/configs","{",status,sizeof(status))==400,"malformed PATCH");
          puts("ABI13_COMBINED_MALFORMED_PATCH_400");
          ck(exchange("PUT","/proxies/LAB-GROUP","{\"name\":\"LAB-OTHER\"}",status,sizeof(status))==409,"native manual selection fence");
          ck(exchange("GET","/proxies/LAB-GROUP","",status,sizeof(status))==200 && strstr(status,"\"now\":\"LAB-PROXY\""),"manual selection remained original");
          puts("ABI13_COMBINED_MANUAL_SELECTION_409_UNCHANGED");
          ck(exchange("PATCH","/configs","{\"mode\":\"global\",\"log-level\":\"debug\"}",status,sizeof(status))==409,"native partial config fence");
          ck(exchange("GET","/configs","",status,sizeof(status))==200 && strstr(status,"\"mode\":\"rule\"") && strstr(status,"\"log-level\":\"info\""),"partial config remained original");
          puts("ABI13_COMBINED_PARTIAL_PATCH_409_UNCHANGED");
          ck(exchange("PATCH","/rules/disable","{\"0\":true}",status,sizeof(status))==409,"native rule toggle fence");
          ck(exchange("GET","/rules","",status,sizeof(status))==200 && strstr(status,"\"disabled\":false"),"rule remained original");
          puts("ABI13_COMBINED_RULE_TOGGLE_409_UNCHANGED");
          ck(exchange("PUT","/configs","{}",status,sizeof(status))==409,"native full config fence");
          puts("ABI13_COMBINED_FULL_PUT_409");
          ck(exchange("GET","/proxies/LAB-FALLBACK","",status,sizeof(status))==200 && strstr(status,"\"fixed\":\"LAB-PROXY\""),"fixture cache restored real fallback selection");
          ck(exchange("DELETE","/proxies/LAB-FALLBACK","",status,sizeof(status))==409,"native clear selection fence");
          ck(exchange("GET","/proxies/LAB-FALLBACK","",status,sizeof(status))==200 && strstr(status,"\"fixed\":\"LAB-PROXY\""),"fallback manual selection remained original");
          puts("ABI13_COMBINED_DELETE_CLEAR_409_UNCHANGED");
          ck(exchange("GET","/group/LAB-AUTO/delay?timeout=1&url=http%3A%2F%2F127.0.0.1%2F","",status,sizeof(status))==409,"native delay-induced clear fence");
          ck(exchange("GET","/proxies/LAB-AUTO","",status,sizeof(status))==200 && strstr(status,"\"fixed\":\"LAB-PROXY\""),"automatic group selection remained original");
          puts("ABI13_COMBINED_DELAY_CLEAR_409_UNCHANGED");
          puts("ABI13_COMBINED_NATIVE_PUBLICATION_GUARDS_PASS");
        }
	ck(system("/sbin/nft list table ip zx")==0,"record actual nft hit");
	kill(pid,SIGTERM);waitpid(pid,NULL,0);
	return 0;
}
